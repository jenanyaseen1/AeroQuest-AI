# AeroQuest AI class demonstration

1. **Read the default mission.** The robot starts at Baggage Sorting. Point to the start, pickup, and destination pins. The blue suitcase needs screening and its delivery to Gate C requires a permit.
2. **Watch BFS find a route.** Press **Start simulation** and pause while the map is amber. Open **Detailed Search Information** and **Current search step** to see the current state and the queue. Step through a few states at the same depth. The green plan appears at the goal, then the robot follows it automatically.
3. **Close a corridor and rerun.** Click Departure Junction ↔ Gate C on the map. Run BFS again. The original route uses the direct corridor. The new plan reaches Gate C through Restricted Service Hall. Both take 11 actions in this default mission. Violet dashed segments show which parts of the previous path differ. Close the remaining Gate C connection to demonstrate exhaustion, then reopen it.
4. **Compare algorithms.** Use **Compare algorithms** and **View route** to bring each solution onto the same map. The summary identifies identical plans and compares how much search they took. For a larger mission, choose **Busy terminal** under **Advanced settings**. BFS and IDS find 25-action solutions with the default settings. DFS and DLS return 39.
5. **Show academic evidence.** Under **Detailed Search Information**, inspect the expansion order and select a pickup child in the state explorer. The location can stay the same while the carried mask changes. For a cutoff example, run DLS with depth zero. Problem formulation, PEAS, and algorithm guarantees are under **Course notes**.

## Answers to common questions

**Where are the rules enforced?** Python's successor function checks open corridors, capacity, screening, permits, and gate assignments. The browser animates the returned actions and states.

**Why can different routes have the same cost?** Each action costs one, regardless of how far a corridor appears to stretch on the map. Different legal routes can have the same number of actions.

**How do failure and cutoff differ?** Exhaustion establishes that no goal is reachable under these rules. A cutoff leaves some states beyond the configured depth. Timeout or expansion-limit status means the outcome remains unresolved.

