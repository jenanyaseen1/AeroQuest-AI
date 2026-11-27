# AeroQuest AI

AeroQuest is a university AI simulator. One baggage robot collects suitcases, screens them when required, obtains a permit for restricted areas, and delivers them to their assigned gates. The Python search uses carrying capacity and corridor closures to decide which actions are legal.

## Run locally

Use Python 3.10 or newer. No packages are required.

```powershell
python app.py
```

Open [http://127.0.0.1:8765](http://127.0.0.1:8765), or use the URL printed in the terminal if that port is busy. On Windows you can double-click `START.bat`. Stop the server with Ctrl+C.

The launcher serves both the page and its JSON API. Opening the HTML file directly or using a static preview server will not run the Python API. After updating AeroQuest, restart the launcher and open the URL it prints so the page and search replay API come from the same version.

## Use the simulator

1. **Set the delivery.** The default mission is ready to run. Use the visible start, suitcase, destination, and screening controls to change it. Open **Advanced settings** for saved missions, extra suitcases, carrying limits, and permits.
2. **Choose an algorithm.** Each option describes how it searches. DLS and IDS show a route-depth setting when selected.
3. **Watch the search.** Press **Start simulation**. Amber shows what Python explores while the robot waits. When Python finds a route, the robot follows it in green. The same controls pause, step, and reset the replay. Select a corridor on the map or open **Block a corridor**. If you change a corridor after solving, the previous plan is available as a dashed purple overlay.
4. **See the results.** At the end of a run, the result appears below the map. A completed delivery includes the route in order, the number of actions, and measured search effort and cost. Press **Compare algorithms** to measure all four on the same mission and show their routes on the map.

Open **Detailed Search Information** for the current search step, exact expansion order, state-space explorer, and JSON export. Long replays group consecutive Python expansions while keeping BFS depth levels and IDS iterations separate. **Course notes** holds the AI concepts. On narrow screens, the map scrolls within its frame.

## Model and files

Python stores state as `(location, carried, screened, delivered, permit)`. The three baggage sets are bit masks over the current mission's suitcases. A pickup changes the carried mask while leaving the location unchanged. All actions cost one unit. BFS and successful IDS find fewest-action plans under these rules. DFS and DLS can return a longer first solution.

- `airport.py` defines the graph and legal transitions. `search.py` runs BFS, DFS, DLS, and IDS.
- `app.py` serves the site, Python results, paged traces, and map replay.
- `index.html`, `styles.css`, `ui.js`, and `map.js` provide the simulator.
- `results.csv` is a measured snapshot with the default depth limits. Runtime varies.
- [PRESENTATION.md](PRESENTATION.md) gives a short classroom walkthrough.

For terminal output with the same engine:

```powershell
python app.py --scenario "Single suitcase" --algorithm all
python app.py --scenario Training --algorithm IDS --limit 12 --trace
```

## Verification

Run `python -B -m unittest -v`. Thirteen tests cover all 36 preset-and-algorithm combinations, distinct custom suitcase and gate assignments, corridor detours and isolation, API responses, termination statuses, and replay frames checked against the exact Python trace.

Edge automation verified mission edits, corridor closures from both the map and the list, live state and frontier data, BFS depth order, DFS backtracking, DLS cutoff, IDS restarts, the handoff to robot delivery, reset, comparison values, and the state explorer. Screenshots were reviewed at laptop and narrow widths.

