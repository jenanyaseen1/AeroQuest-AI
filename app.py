"""Run the local AeroQuest web app, or inspect the same Python searches in a terminal."""

import argparse
import os
from collections import OrderedDict
import errno
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import groupby
import json
from operator import itemgetter
from pathlib import Path
import socket
from threading import Lock, Timer
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
import webbrowser

from airport import Airport, BAGS, CORRIDORS, NODES, RESTRICTED, SCENARIOS, action_label, integer, mission_config
from search import ALGORITHMS, FRONTIER_PREVIEW, MAX_DEPTH, MAX_EXPANSIONS, TIME_LIMIT, search

ROOT = Path(__file__).resolve().parent
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/ui.js": ("ui.js", "text/javascript; charset=utf-8"),
    "/map.js": ("map.js", "text/javascript; charset=utf-8"),
}
JOBS = OrderedDict()
CACHE_LOCK = Lock()
SEARCH_LOCK = Lock()
PAGE_SIZE = 24
DEFAULT_PORT = 8765


class LocalServer(ThreadingHTTPServer):
    # Windows reuse-address semantics can allow two processes on the same port.
    allow_reuse_address = not hasattr(socket, "SO_EXCLUSIVEADDRUSE")

    def server_bind(self):
        if not self.allow_reuse_address:
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def solve(scenario, algo, limit=40):
    """Retain the original callable entry point for local Python experiments."""
    return search(Airport(mission_config(scenario)), algo, limit, limit)


def replay_frames(result):
    """Group consecutive real expansions without crossing BFS levels or IDS iterations."""
    trace = result["trace"]
    batch_size = max(1, (len(trace) + 63) // 64)
    rounds = result["iterations"] or [{"first": 0, "count": len(trace)}]
    if result["algorithm"] == "BFS":
        rounds = []
        first = 0
        for _, level in groupby(trace, key=itemgetter(1)):
            count = sum(1 for _ in level)
            rounds.append({"first": first, "count": count})
            first += count
    frames = []
    for run in rounds:
        end = run["first"] + run["count"]
        for start in range(run["first"], end, batch_size):
            stop = min(start + batch_size, end)
            batch = trace[start:stop]
            locations = dict.fromkeys(event[0][0] for event in batch)
            moves = {
                tuple(sorted((trace[parent][0][0], state[0])))
                for state, _, parent, action, *_ in batch
                if parent is not None and action[0] == "move"
            }
            state, depth, parent, action, limit, pending, frontier, at_limit = batch[-1]
            backtracks = sum(
                1 for i, (_, _, branch_parent, *_) in enumerate(batch, start)
                if branch_parent is not None and branch_parent != i - 1
            ) if result["algorithm"] != "BFS" else 0
            frames.append(dict(
                first=start, through=stop - 1, state=state, depth=depth,
                action=action, limit=limit,
                locations=list(locations), moves=sorted(moves),
                parent=parent, pending=pending, frontier=frontier,
                boundary=at_limit, boundaries=sum(event[7] for event in batch),
                backtracks=backtracks,
                recent=[
                    dict(index=i, state=trace[i][0], depth=trace[i][1], action=trace[i][3], limit=trace[i][4])
                    for i in range(max(run["first"] if result["algorithm"] == "IDS" else 0, stop - 3), stop)
                ],
            ))
    return frames


class Handler(BaseHTTPRequestHandler):
    server_version = "AeroQuestAI/2"

    def respond(self, body, content_type, status=HTTPStatus.OK, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def json_response(self, data, status=HTTPStatus.OK, filename=None):
        self.respond(json.dumps(data, separators=(",", ":")).encode(), "application/json", status, filename)

    def problem(self, message, status=HTTPStatus.BAD_REQUEST):
        self.json_response({"error": message}, status)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path in STATIC:
            filename, content_type = STATIC[url.path]
            self.respond((ROOT / filename).read_bytes(), content_type)
        elif url.path == "/api/model":
            self.json_response(dict(
                application="aeroquest-ai", apiVersion=4,
                nodes=NODES, corridors=CORRIDORS, bags=BAGS, restricted=RESTRICTED,
                scenarios=SCENARIOS, algorithms=ALGORITHMS, maxDepth=MAX_DEPTH,
                maxExpansions=MAX_EXPANSIONS, timeLimit=TIME_LIMIT, frontierPreview=FRONTIER_PREVIEW,
                pageSize=PAGE_SIZE,
            ))
        elif url.path in ("/api/trace", "/api/export", "/api/replay"):
            self.serve_result(url.path, parse_qs(url.query))
        elif url.path == "/favicon.ico":
            self.respond(b"", "image/x-icon", HTTPStatus.NO_CONTENT)
        else:
            self.problem("Page not found.", HTTPStatus.NOT_FOUND)

    def serve_result(self, route, params):
        job_id = params.get("job", [""])[0]
        with CACHE_LOCK:
            job = JOBS.get(job_id)
            if job:
                JOBS.move_to_end(job_id)
        if job is None:
            self.problem("This trace has expired. Run the search again.", HTTPStatus.NOT_FOUND)
            return
        if route == "/api/export":
            self.json_response(job, filename="aeroquest-search.json")
            return
        algorithm = params.get("algorithm", [""])[0]
        result = next((run for run in job["results"] if run["algorithm"] == algorithm), None)
        if result is None:
            self.problem("That algorithm was not part of the selected run.")
            return
        if route == "/api/replay":
            self.json_response(replay_frames(result))
            return
        trace = result["trace"]
        try:
            index = int(params.get("index", ["0"])[0])
            if not 0 <= index < len(trace):
                raise ValueError
        except ValueError:
            self.problem("Choose an expansion within the recorded trace.")
            return
        offset = index // PAGE_SIZE * PAGE_SIZE
        parent = trace[index][2]
        children = []
        child_count = 0
        for position in range(index + 1, len(trace)):
            if trace[position][2] == index:
                child_count += 1
                if len(children) < 12:
                    children.append([position, trace[position]])
        self.json_response(dict(
            offset=offset, events=trace[offset:offset + PAGE_SIZE],
            parent=[parent, trace[parent]] if parent is not None else None,
            children=children, childCount=child_count,
        ))

    def do_POST(self):
        if self.path != "/search":
            self.problem("Page not found.", HTTPStatus.NOT_FOUND)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 4096:
                raise ValueError("Provide a search request of at most 4 KB.")
            request = json.loads(self.rfile.read(size))
            if not isinstance(request, dict):
                raise ValueError("Provide a search settings object.")
            config = mission_config(request.get("scenario"), request.get("overrides"))
            algorithms = request.get("algorithms")
            if (not isinstance(algorithms, list) or not 1 <= len(algorithms) <= len(ALGORITHMS)
                    or any(algorithm not in ALGORITHMS for algorithm in algorithms)
                    or len(set(algorithms)) != len(algorithms)):
                raise ValueError("Choose one or more distinct search algorithms.")
            common_limit = request.get("limit", 40)
            dls = integer(request.get("dlsLimit", common_limit), 0, MAX_DEPTH, "DLS depth limit")
            ids = integer(request.get("idsLimit", common_limit), 0, MAX_DEPTH, "IDS maximum depth")
        except (ValueError, UnicodeError) as error:
            self.problem(str(error))
            return

        if not SEARCH_LOCK.acquire(blocking=False):
            self.problem("Another search is running. Try again in a moment.", HTTPStatus.SERVICE_UNAVAILABLE)
            return
        try:
            airport = Airport(config)
            results = [search(airport, algorithm, dls, ids) for algorithm in algorithms]
            job_id = uuid4().hex
            with CACHE_LOCK:
                JOBS[job_id] = dict(mission=config, dlsLimit=dls, idsLimit=ids, results=results)
                while len(JOBS) > 2:
                    JOBS.popitem(last=False)
        finally:
            SEARCH_LOCK.release()
        summaries = [{key: value for key, value in run.items() if key != "trace"} for run in results]
        self.json_response(dict(job=job_id, results=summaries))


def print_run(airport, result, full_trace):
    print(f"\n{result['algorithm']} | {result['status'].replace('_', ' ')} | "
          f"{result['expanded']} expanded | {result['ms']} ms")
    print("Expansion order (location, carried, screened, delivered, permit):")

    def bag_ids(mask):
        return ",".join(bag["id"] for i, bag in enumerate(airport.bags) if mask & (1 << i)) or "-"

    trace = result["trace"]
    for index, (state, depth, _, action, limit, *_) in enumerate(trace if full_trace else trace[:12], 1):
        location, carried, screened, delivered, permit = state
        description = (NODES[location][2], bag_ids(carried), bag_ids(screened), bag_ids(delivered), permit)
        print(f"  {index:>6}  depth {depth:<3}  {description}  {action_label(action, airport.bags)}"
              + (f"  [limit {limit}]" if limit is not None else ""))
    if not full_trace and len(trace) > 12:
        print(f"  ... {len(trace) - 12} more expansions (use --trace for all)")
    print(f"Solution path | cost {result['cost'] if result['cost'] is not None else '-'}")
    for step, entry in enumerate(result["path"]):
        print(f"  {step:>3}  {entry['label']}  |  {NODES[entry['state'][0]][2]}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=SCENARIOS, help="Run a preset in the terminal instead of starting the web app.")
    parser.add_argument("--algorithm", choices=(*ALGORITHMS, "all"), default="BFS")
    parser.add_argument("--limit", type=int, default=40, help="Terminal depth limit for DLS and IDS (0-60).")
    parser.add_argument("--trace", action="store_true", help="Print the full terminal expansion trace.")
    parser.add_argument("--no-browser", action="store_true", help="Serve without launching a browser.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", DEFAULT_PORT)))
    args = parser.parse_args()
    if args.scenario:
        try:
            limit = integer(args.limit, 0, MAX_DEPTH, "Depth limit")
        except ValueError as error:
            parser.error(str(error))
        airport = Airport(mission_config(args.scenario))
        for algorithm in ALGORITHMS if args.algorithm == "all" else [args.algorithm]:
            print_run(airport, search(airport, algorithm, limit, limit), args.trace)
        return
    try:
        server = LocalServer(("0.0.0.0", args.port), Handler)
    except OSError as error:
        occupied = error.errno == errno.EADDRINUSE or getattr(error, "winerror", None) in (10013, 10048)
        if args.port != DEFAULT_PORT or not occupied:
            parser.error(f"Could not start the local server on port {args.port}: {error}")
        print(f"Port {DEFAULT_PORT} is unavailable. Choosing an open local port.", flush=True)
        server = LocalServer(("0.0.0.0", 0), Handler)
    with server:
        address = f"http://127.0.0.1:{server.server_port}"
        print(f"AeroQuest AI is running at {address}", flush=True)
        if not args.no_browser:
            Timer(0.5, webbrowser.open, args=(address,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

