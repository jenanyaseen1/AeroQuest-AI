"""Uninformed graph search and the trace shared by the UI and terminal."""

from collections import deque
from time import perf_counter

from airport import action_label

ALGORITHMS = ("BFS", "DFS", "DLS", "IDS")
MAX_DEPTH = 60
MAX_EXPANSIONS = 120_000
TIME_LIMIT = 3.0
FRONTIER_PREVIEW = 5
ROOT_ACTION = ("start", None)


class Search:
    def __init__(self, airport, algorithm, dls_limit, ids_limit, expansion_limit, time_limit):
        self.airport = airport
        self.algorithm = algorithm
        self.dls_limit = dls_limit
        self.ids_limit = ids_limit
        self.expansion_limit = expansion_limit
        self.time_limit = time_limit
        self.started = perf_counter()
        self.trace = []
        self.unique = set()
        self.generated = 0
        self.peak = 0
        self.depth = 0
        self.iterations = []

    def traverse(self, limit=None):
        fifo = self.algorithm == "BFS"
        frontier = deque([(self.airport.start, 0, None, ROOT_ACTION)])
        best = {} if limit is not None else {self.airport.start: 0}
        boundary = set()

        while frontier:
            self.peak = max(self.peak, len(frontier))
            if len(self.trace) >= self.expansion_limit:
                return "resource_limit", None
            if perf_counter() - self.started >= self.time_limit:
                return "timeout", None
            state, depth, parent, action = frontier.popleft() if fifo else frontier.pop()
            # A shallower revisit can explore more successors within the depth limit.
            if limit is not None:
                if best.get(state, limit + 1) <= depth:
                    continue
                best[state] = depth

            index = len(self.trace)
            self.unique.add(state)
            self.depth = max(self.depth, depth)
            at_limit = limit is not None and depth == limit
            goal = self.airport.goal(state)
            if not goal:
                successors = list(self.airport.successors(state))
                self.generated += len(successors)
                if at_limit:
                    boundary.update(child for child, _ in successors)
                elif limit is not None:
                    for child, edge in reversed(successors):
                        if best.get(child, limit + 1) > depth + 1:
                            frontier.append((child, depth + 1, index, edge))
                else:
                    for child, edge in successors:
                        if child not in best:
                            best[child] = depth + 1
                            frontier.append((child, depth + 1, index, edge))

            preview = [
                (frontier[i if fifo else -1 - i][0], frontier[i if fifo else -1 - i][1])
                for i in range(min(FRONTIER_PREVIEW, len(frontier)))
            ]
            self.trace.append((state, depth, parent, action, limit, len(frontier), preview, at_limit))
            if goal:
                return "success", index

        # If every boundary successor was reached elsewhere, the reached set is
        # closed under successors. Exhaustion then proves failure even for DLS.
        return ("cutoff" if boundary.difference(best) else "failure"), None

    def run(self):
        if self.algorithm in ("BFS", "DFS"):
            status, goal_index = self.traverse()
        else:
            limits = [self.dls_limit] if self.algorithm == "DLS" else range(self.ids_limit + 1)
            for limit in limits:
                first = len(self.trace)
                status, goal_index = self.traverse(limit)
                self.iterations.append(dict(limit=limit, first=first, count=len(self.trace) - first, status=status))
                if status != "cutoff":
                    break

        path = []
        index = goal_index
        while index is not None:
            state, _, parent, action, *_ = self.trace[index]
            path.append(dict(state=state, action=action, traceIndex=index, label=action_label(action, self.airport.bags)))
            index = parent
        path.reverse()
        length = len(path) - 1 if path else None
        return dict(
            algorithm=self.algorithm, status=status, cost=length, length=length,
            expanded=len(self.trace), unique=len(self.unique), generated=self.generated,
            peak=self.peak, depth=self.depth, ms=round((perf_counter() - self.started) * 1000, 2),
            path=path, iterations=self.iterations, trace=self.trace,
        )


def search(airport, algorithm, dls_limit=40, ids_limit=40, *,
           expansion_limit=MAX_EXPANSIONS, time_limit=TIME_LIMIT):
    if algorithm not in ALGORITHMS:
        raise ValueError("Choose BFS, DFS, DLS or IDS.")
    return Search(airport, algorithm, dls_limit, ids_limit, expansion_limit, time_limit).run()
