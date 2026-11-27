"""Regression tests for mission rules, all search strategies, and the local API."""

import json
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from airport import Airport, CORRIDORS, RESTRICTED, SCENARIOS, mission_config
from app import Handler, LocalServer
from search import ALGORITHMS, search


class MissionTests(unittest.TestCase):
    def test_all_presets_and_algorithms_replay_legal_solutions(self):
        expected_bfs = {
            "Single suitcase": 11, "Beginner": 6, "Training": 11, "Security challenge": 12, "Restricted access": 15,
            "Capacity challenge": 17, "Closed corridor": 33, "Busy terminal": 25,
        }
        for name in SCENARIOS:
            airport = Airport(mission_config(name))
            for algorithm in ALGORITHMS:
                with self.subTest(mission=name, algorithm=algorithm):
                    result = search(airport, algorithm)
                    if name == "Impossible mission":
                        self.assertEqual(result["status"], "failure")
                        self.assertEqual(result["path"], [])
                        continue
                    self.assertEqual(result["status"], "success")
                    path = result["path"]
                    self.assertEqual(path[0]["state"], airport.start)
                    self.assertTrue(airport.goal(path[-1]["state"]))
                    self.assertEqual(result["cost"], len(path) - 1)
                    if algorithm in ("BFS", "IDS"):
                        self.assertEqual(result["cost"], expected_bfs[name])
                    for previous, entry in zip(path, path[1:]):
                        state = entry["state"]
                        kind, target = entry["action"]
                        self.assertIn((state, entry["action"]), list(airport.successors(previous["state"])))
                        self.assertLessEqual(state[1].bit_count(), airport.config["capacity"])
                        if kind == "move":
                            for index in airport.config["closed"]:
                                self.assertNotEqual({previous["state"][0], state[0]}, set(CORRIDORS[index]))
                            if target in RESTRICTED:
                                self.assertTrue(previous["state"][4])
                        if kind == "deliver":
                            bag = airport.bags[target]
                            self.assertEqual(state[0], bag["gate"])
                            self.assertTrue(not bag["screen"] or previous["state"][2] & (1 << target))

    def test_preconditions_remove_illegal_actions(self):
        airport = Airport(mission_config("Closed corridor"))
        self.assertFalse(any(action[0] == "pick" for _, action in airport.successors(("Check-in", 1, 0, 0, False))))
        self.assertNotIn(("move", "Junction"), [action for _, action in airport.successors(("Security", 1, 0, 0, False))])
        self.assertNotIn(("move", "Gate C"), [action for _, action in airport.successors(("Junction", 4, 4, 0, False))])
        self.assertNotIn(("deliver", 0), [action for _, action in airport.successors(("Gate A", 1, 0, 0, True))])
        self.assertNotIn(("deliver", 0), [action for _, action in airport.successors(("Gate B", 1, 1, 0, True))])
        self.assertIn(("deliver", 0), [action for _, action in airport.successors(("Gate A", 1, 1, 0, True))])

    def test_custom_mission_changes_real_transitions(self):
        airport = Airport(mission_config("Restricted access", {
            "start": "Gate C", "restricted": False, "capacity": 2, "closed": [11],
            "screening": [True, False, False, False],
        }))
        result = search(airport, "BFS")
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["path"][0]["state"], ("Gate C", 0, 0, 0, False))
        self.assertIn(("screen", 0), [entry["action"] for entry in result["path"]])
        self.assertNotIn(("permit", None), [entry["action"] for entry in result["path"]])
        self.assertNotIn(("move", "Junction"), [action for _, action in airport.successors(airport.start)])

    def test_mission_validation(self):
        for settings in [
            {"start": "Gate C"}, {"count": 5}, {"capacity": True}, {"closed": [12]},
            {"closed": "5"}, {"screening": [True]}, {"restricted": 1}, {"unknown": 0},
        ]:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                mission_config("Training", settings)

    def test_single_suitcase_selector_changes_identity_screening_and_gate(self):
        config = mission_config("Single suitcase", {
            "bag": 1, "destination": "Gate B", "start": "Service hall", "screening": [False, True, False, False],
        })
        airport = Airport(config)
        self.assertEqual(airport.bags[0]["id"], "B02")
        run = search(airport, "BFS")
        self.assertEqual(run["status"], "success")
        self.assertEqual(run["path"][0]["state"][0], "Service hall")
        self.assertIn("Screen orange suitcase", [entry["label"] for entry in run["path"]])
        self.assertEqual(run["path"][-1]["state"][0], "Gate B")
        self.assertEqual(run["path"][-1]["label"], "Deliver orange suitcase")
        with self.assertRaises(ValueError):
            mission_config("Single suitcase", {"destination": "Security"})
        with self.assertRaises(ValueError):
            mission_config("Training", {"bag": 1})

    def test_custom_deliveries_keep_distinct_suitcase_ids_and_gates(self):
        overrides = {
            "count": 2,
            "deliveries": [{"bag": 3, "gate": "Gate C"}, {"bag": 1, "gate": "Gate A"}],
            "screening": [False, False, False, True],
        }
        airport = Airport(mission_config("Single suitcase", overrides))
        self.assertEqual([bag["id"] for bag in airport.bags], ["B04", "B02"])
        run = search(airport, "BFS")
        self.assertEqual(run["status"], "success")
        self.assertIn("Screen green suitcase", [entry["label"] for entry in run["path"]])
        deliveries = {
            entry["label"]: entry["state"][0]
            for entry in run["path"] if entry["action"][0] == "deliver"
        }
        self.assertEqual(deliveries, {"Deliver green suitcase": "Gate C", "Deliver orange suitcase": "Gate A"})
        invalid = [
            [{"bag": 3, "gate": "Gate C"}, {"bag": 3, "gate": "Gate A"}],
            [{"bag": 3, "gate": "Gate C"}, {"bag": 1, "gate": "Security"}],
            [{"bag": 3, "gate": "Gate C"}],
        ]
        for entries in invalid:
            with self.subTest(deliveries=entries), self.assertRaises(ValueError):
                mission_config("Single suitcase", overrides | {"deliveries": entries})

    def test_gate_c_detour_and_isolation(self):
        normal = search(Airport(mission_config("Single suitcase")), "BFS")
        alternate = search(Airport(mission_config("Single suitcase", {"closed": [11]})), "BFS")
        self.assertEqual(alternate["status"], "success")
        self.assertNotEqual(normal["path"], alternate["path"])
        gate_index = next(i for i, step in enumerate(alternate["path"]) if step["state"][0] == "Gate C")
        self.assertEqual(alternate["path"][gate_index - 1]["state"][0], "Restricted hall")
        isolated = search(Airport(mission_config("Single suitcase", {"closed": [8, 11]})), "BFS")
        self.assertEqual(isolated["status"], "failure")


class SearchTests(unittest.TestCase):
    def setUp(self):
        self.airport = Airport(mission_config("Training"))

    def test_cutoff_failure_timeout_and_expansion_limit_are_distinct(self):
        self.assertEqual(search(self.airport, "DLS", dls_limit=0)["status"], "cutoff")
        self.assertEqual(search(self.airport, "IDS", ids_limit=0)["status"], "cutoff")
        self.assertEqual(search(self.airport, "BFS", time_limit=0)["status"], "timeout")
        result = search(self.airport, "BFS", expansion_limit=1)
        self.assertEqual((result["status"], result["expanded"]), ("resource_limit", 1))
        isolated = Airport(mission_config("Beginner", {"closed": list(range(len(CORRIDORS))), "start": "Sorting"}))
        self.assertEqual(search(isolated, "DLS", dls_limit=0)["status"], "failure")

    def test_trace_records_full_states_and_real_parent_edges(self):
        for algorithm in ALGORITHMS:
            with self.subTest(algorithm=algorithm):
                result = search(self.airport, algorithm)
                trace = result["trace"]
                self.assertEqual(result["expanded"], len(trace))
                self.assertEqual(result["unique"], len({event[0] for event in trace}))
                self.assertEqual(result["depth"], max(event[1] for event in trace))
                self.assertTrue(any(event[0][0] == "Check-in" and event[0][1] for event in trace))
                if algorithm == "BFS":
                    depths = [event[1] for event in trace]
                    self.assertEqual(depths, sorted(depths))
                for index, (state, depth, parent, action, limit, pending, preview, at_limit) in enumerate(trace):
                    self.assertEqual(len(preview), min(5, pending))
                    self.assertEqual(at_limit, depth == limit)
                    self.assertLessEqual(pending, result["peak"])
                    if parent is None:
                        self.assertEqual(state, self.airport.start)
                        self.assertEqual(depth, 0)
                        continue
                    self.assertLess(parent, index)
                    self.assertEqual(trace[parent][1] + 1, depth)
                    self.assertEqual(trace[parent][4], limit)
                    self.assertIn((state, action), list(self.airport.successors(trace[parent][0])))
                for entry in result["path"]:
                    self.assertEqual(trace[entry["traceIndex"]][0], entry["state"])
                if algorithm == "IDS":
                    self.assertEqual([item["limit"] for item in result["iterations"]], list(range(result["cost"] + 1)))
                    self.assertEqual(sum(item["count"] for item in result["iterations"]), len(trace))


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = LocalServer(("127.0.0.1", 0), Handler)
        cls.worker = Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()
        cls.root = f"http://127.0.0.1:{cls.server.server_port}"
        cls.client = build_opener(ProxyHandler({}))

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.worker.join()

    def fetch(self, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        with self.client.open(Request(self.root + path, data=data), timeout=5) as response:
            return json.load(response)

    def test_run_trace_and_export_share_results(self):
        model = self.fetch("/api/model")
        self.assertEqual(model["application"], "aeroquest-ai")
        self.assertEqual(model["corridors"], [list(corridor) for corridor in CORRIDORS])
        response = self.fetch("/search", {"scenario": "Training", "algorithms": list(ALGORITHMS)})
        job = response["job"]
        self.assertEqual(len(response["results"]), 4)
        export = self.fetch(f"/api/export?job={job}")
        bfs = export["results"][0]
        trace = self.fetch(f"/api/trace?job={job}&algorithm=BFS&index=25")
        self.assertEqual(trace["offset"], 24)
        self.assertEqual(trace["events"], bfs["trace"][24:48])
        self.assertEqual(trace["parent"][0], bfs["trace"][25][2])
        self.assertEqual(response["results"][0], {key: value for key, value in bfs.items() if key != "trace"})
        with self.assertRaises(HTTPError) as error:
            self.fetch(f"/api/trace?job={job}&algorithm=BFS&index=-1")
        self.assertEqual(error.exception.code, 400)

    def test_invalid_request_is_rejected(self):
        for options in [{"dlsLimit": 61}, {"idsLimit": "10"}, {"algorithms": [["BFS"]]}, {"overrides": {"count": 0}}]:
            with self.subTest(options=options), self.assertRaises(HTTPError) as error:
                self.fetch("/search", {"scenario": "Training", "algorithms": ["BFS"]} | options)
            self.assertEqual(error.exception.code, 400)

    def test_application_and_api_are_served_from_the_same_origin(self):
        with self.client.open(self.root + "/", timeout=5) as response:
            self.assertEqual(response.headers.get_content_type(), "text/html")
            self.assertIn(b'id="sim-map"', response.read())
        with self.client.open(self.root + "/api/model", timeout=5) as response:
            self.assertEqual(response.headers.get_content_type(), "application/json")
            model = json.load(response)
            self.assertEqual((model["application"], model["apiVersion"]), ("aeroquest-ai", 4))
        for path in ("/api/missing", "/app.py"):
            with self.assertRaises(HTTPError) as error:
                self.fetch(path)
            self.assertEqual(error.exception.code, 404)
            self.assertEqual(error.exception.headers.get_content_type(), "application/json")
            self.assertEqual(json.load(error.exception)["error"], "Page not found.")

    def test_replay_groups_actual_expansions_and_preserves_ids_iterations(self):
        response = self.fetch("/search", {"scenario": "Training", "algorithms": ["BFS", "DFS", "DLS", "IDS"]})
        job = response["job"]
        export = self.fetch(f"/api/export?job={job}")
        for result in export["results"]:
            with self.subTest(algorithm=result["algorithm"]):
                trace = result["trace"]
                replay = self.fetch(f"/api/replay?job={job}&algorithm={result['algorithm']}")
                groups = result["depth"] + 1 if result["algorithm"] == "BFS" else len(result["iterations"])
                self.assertLessEqual(len(replay), 64 + groups)
                next_index = 0
                for frame in replay:
                    self.assertEqual(frame["first"], next_index)
                    next_index = frame["through"] + 1
                    batch = trace[frame["first"]:next_index]
                    self.assertEqual(frame["state"], batch[-1][0])
                    self.assertEqual(frame["depth"], batch[-1][1])
                    self.assertEqual(frame["action"], batch[-1][3])
                    self.assertEqual(frame["parent"], batch[-1][2])
                    self.assertEqual(frame["pending"], batch[-1][5])
                    self.assertEqual(frame["frontier"], batch[-1][6])
                    self.assertEqual(frame["boundary"], batch[-1][7])
                    self.assertEqual(frame["boundaries"], sum(event[7] for event in batch))
                    expected_backtracks = sum(
                        event[2] is not None and event[2] != index - 1
                        for index, event in enumerate(batch, frame["first"])
                    ) if result["algorithm"] != "BFS" else 0
                    self.assertEqual(frame["backtracks"], expected_backtracks)
                    self.assertEqual(frame["recent"][-1]["index"], next_index - 1)
                    if result["algorithm"] == "BFS":
                        self.assertEqual([item["index"] for item in frame["recent"]],
                                         list(range(max(0, next_index - 3), next_index)))
                    for item in frame["recent"]:
                        actual = trace[item["index"]]
                        self.assertEqual([item["state"], item["depth"], item["action"], item["limit"]],
                                         [actual[0], actual[1], actual[3], actual[4]])
                    self.assertTrue(all(event[4] == frame["limit"] for event in batch))
                    if result["algorithm"] == "BFS":
                        self.assertTrue(all(event[1] == frame["depth"] for event in batch))
                    self.assertEqual(set(frame["locations"]), {event[0][0] for event in batch})
                    self.assertEqual({tuple(move) for move in frame["moves"]}, {
                        tuple(sorted((trace[parent][0][0], state[0])))
                        for state, _, parent, action, *_ in batch
                        if parent is not None and action[0] == "move"
                    })
                self.assertEqual(next_index, result["expanded"])


if __name__ == "__main__":
    unittest.main()
