"""The fictional terminal, mission presets, and deterministic successor function."""

NODES = {
    "Check-in": (132, 253, "Check-in A"),
    "Sorting": (323, 253, "Baggage Sorting"),
    "Security": (484, 104, "Security Screening"),
    "Permit office": (484, 360, "Access Permit Office"),
    "Junction": (660, 253, "Departure Junction"),
    "Gate A": (827, 101, "Departure Gate A"),
    "Gate B": (827, 253, "Departure Gate B"),
    "Gate C": (827, 408, "Departure Gate C"),
    "Service hall": (323, 466, "Service Corridor"),
    "Restricted hall": (660, 466, "Restricted Service Hall"),
}

CORRIDORS = [
    ("Check-in", "Sorting"), ("Sorting", "Security"), ("Sorting", "Permit office"),
    ("Sorting", "Service hall"), ("Security", "Junction"), ("Permit office", "Junction"),
    ("Service hall", "Restricted hall"), ("Permit office", "Restricted hall"),
    ("Restricted hall", "Gate C"), ("Junction", "Gate A"), ("Junction", "Gate B"),
    ("Junction", "Gate C"),
]

RESTRICTED = ("Restricted hall", "Gate C")

BAGS = [
    dict(id="B01", name="Blue suitcase", color="#1674cc", origin="Check-in", gate="Gate A", screen=True),
    dict(id="B02", name="Orange suitcase", color="#b7530f", origin="Check-in", gate="Gate B", screen=False),
    dict(id="B03", name="Purple suitcase", color="#7648bd", origin="Check-in", gate="Gate C", screen=True),
    dict(id="B04", name="Green suitcase", color="#138063", origin="Check-in", gate="Gate A", screen=False),
]


def preset(name, difficulty, description, count, capacity, closed=(), screening=None):
    return dict(
        name=name, difficulty=difficulty, description=description, count=count, capacity=capacity,
        start="Check-in", closed=list(closed), restricted=True,
        screening=screening if screening is not None else [bag["screen"] for bag in BAGS],
    )


SCENARIOS = {
    "Single suitcase": preset("Single suitcase", "Beginner", "A single-bag delivery through the terminal.", 1, 1) | {
        "start": "Sorting", "bag": 0, "destination": "Gate C",
    },
    "Beginner": preset("Beginner", "Beginner", "Collect one bag at check-in and deliver it directly to Gate A.", 1, 1, screening=[False, False, True, False]),
    "Training": preset("Training", "Intermediate", "Deliver two suitcases to different departure gates. Screen the blue suitcase first.", 2, 2),
    "Security challenge": preset("Security challenge", "Intermediate", "Both suitcases must pass security screening before delivery.", 2, 2, screening=[True, True, True, False]),
    "Restricted access": preset("Restricted access", "Advanced", "Collect a permit before entering Gate C to deliver the purple suitcase.", 3, 3, screening=[False] * 4),
    "Capacity challenge": preset("Capacity challenge", "Intermediate", "Carry only one suitcase at a time, so each remaining bag requires a return trip.", 2, 1),
    "Closed corridor": preset("Closed corridor", "Advanced", "The corridor from security to the departure junction is closed. Find a different way around.", 3, 1, (4,)),
    "Busy terminal": preset("Busy terminal", "Advanced", "Route four suitcases through screening, permit checks and a two-bag capacity limit.", 4, 2),
    "Impossible mission": preset("Impossible mission", "Unsolvable preset", "Both corridors into Gate C are closed while a suitcase still needs delivery there.", 3, 2, (8, 11)),
}

GATES = ("Gate A", "Gate B", "Gate C")
OVERRIDE_KEYS = {"start", "count", "capacity", "closed", "screening", "restricted", "bag", "destination", "deliveries"}


def integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label} must be an integer between {low} and {high}.")
    return value


def mission_config(scenario, overrides=None):
    if not isinstance(scenario, str) or scenario not in SCENARIOS:
        raise ValueError("Choose a valid mission.")
    if overrides is None:
        overrides = {}
    if not isinstance(overrides, dict) or overrides.keys() - OVERRIDE_KEYS:
        raise ValueError("Invalid mission settings.")
    config = SCENARIOS[scenario] | overrides
    integer(config["count"], 1, len(BAGS), "Suitcase count")
    integer(config["capacity"], 1, len(BAGS), "Carrying capacity")
    if type(config["restricted"]) is not bool:
        raise ValueError("Restricted access must be enabled or disabled.")
    permitted_starts = NODES.keys() - (RESTRICTED if config["restricted"] else ())
    if not isinstance(config["start"], str) or config["start"] not in permitted_starts:
        raise ValueError("Choose a starting point the robot can enter without a permit.")
    if not isinstance(config["closed"], list) or len(config["closed"]) > len(CORRIDORS):
        raise ValueError("Invalid corridor closures.")
    for corridor in config["closed"]:
        integer(corridor, 0, len(CORRIDORS) - 1, "Corridor")
    config["closed"] = sorted(set(config["closed"]))
    screening = config["screening"]
    if not isinstance(screening, list) or len(screening) != len(BAGS) or any(type(flag) is not bool for flag in screening):
        raise ValueError("Choose a screening requirement for each suitcase.")
    if "deliveries" in config:
        deliveries = config["deliveries"]
        if not isinstance(deliveries, list) or len(deliveries) != config["count"]:
            raise ValueError("Choose a suitcase and gate for each delivery.")
        selected = set()
        for delivery in deliveries:
            if not isinstance(delivery, dict) or delivery.keys() != {"bag", "gate"}:
                raise ValueError("Choose a suitcase and gate for each delivery.")
            bag = integer(delivery["bag"], 0, len(BAGS) - 1, "Suitcase")
            if bag in selected or delivery["gate"] not in GATES:
                raise ValueError("Choose distinct suitcases and valid departure gates.")
            selected.add(bag)
        config.pop("bag", None)
        config.pop("destination", None)
    elif "bag" in config or "destination" in config:
        if config["count"] != 1:
            raise ValueError("Choose a custom suitcase and gate for a single-bag mission.")
        integer(config.get("bag", 0), 0, len(BAGS) - 1, "Suitcase")
        if config.get("destination", BAGS[config.get("bag", 0)]["gate"]) not in GATES:
            raise ValueError("Choose a valid departure gate.")
    return config


class Airport:
    """A hashable state is (location, carried, screened, delivered, permit).

    The three baggage fields are bit masks. Bit i refers to suitcase i.
    Each successor costs one action, including moves of different drawn lengths.
    """

    def __init__(self, config):
        self.config = config
        indices = [config["bag"]] if "bag" in config else range(config["count"])
        deliveries = config.get("deliveries")
        if deliveries is None:
            deliveries = [{"bag": i, "gate": config.get("destination", BAGS[i]["gate"])} for i in indices]
        self.bags = [
            BAGS[delivery["bag"]] | {"screen": config["screening"][delivery["bag"]], "gate": delivery["gate"]}
            for delivery in deliveries
        ]
        self.start = (config["start"], 0, 0, 0, False)
        self.all_delivered = (1 << len(self.bags)) - 1
        self.restricted = set(RESTRICTED) if config["restricted"] else set()
        self.neighbors = {location: [] for location in NODES}
        for index, (a, b) in enumerate(CORRIDORS):
            if index not in config["closed"]:
                self.neighbors[a].append(b)
                self.neighbors[b].append(a)

    def goal(self, state):
        return state[3] == self.all_delivered

    def successors(self, state):
        location, carried, screened, delivered, permit = state
        for neighbor in self.neighbors[location]:
            if permit or neighbor not in self.restricted:
                yield (neighbor, carried, screened, delivered, permit), ("move", neighbor)

        if carried.bit_count() < self.config["capacity"]:
            for index, bag in enumerate(self.bags):
                bit = 1 << index
                if location == bag["origin"] and not (carried | delivered) & bit:
                    yield (location, carried | bit, screened, delivered, permit), ("pick", index)

        if location == "Security":
            for index, bag in enumerate(self.bags):
                bit = 1 << index
                if carried & bit and bag["screen"] and not screened & bit:
                    yield (location, carried, screened | bit, delivered, permit), ("screen", index)

        if location == "Permit office" and not permit and self.restricted:
            yield (location, carried, screened, delivered, True), ("permit", None)

        for index, bag in enumerate(self.bags):
            bit = 1 << index
            if carried & bit and location == bag["gate"] and (not bag["screen"] or screened & bit):
                yield (location, carried ^ bit, screened, delivered | bit, permit), ("deliver", index)


def action_label(action, bags=BAGS):
    kind, target = action
    if kind == "move":
        return f"Move to {NODES[target][2]}"
    if kind in ("pick", "screen", "deliver"):
        verb = {"pick": "Pick up", "screen": "Screen", "deliver": "Deliver"}[kind]
        return f"{verb} {bags[target]['name'].lower()}"
    return "Obtain access permit" if kind == "permit" else "Initial state"
