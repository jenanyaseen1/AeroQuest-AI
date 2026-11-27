import { mountMap } from './map.js';

const $ = id => document.getElementById(id);
const number = value => value.toLocaleString('en-US');
const statusNames = { success: 'Solution found', failure: 'No solution', cutoff: 'Depth cutoff', timeout: 'Timed out', resource_limit: 'Expansion limit' };
const gates = ['Gate A', 'Gate B', 'Gate C'];
const quick = 'Single suitcase';
const missionLabels = {
  Beginner: 'Beginner · practice delivery',
  Training: 'Training · deliver two suitcases',
};

let model, draft, mission, terminal;
let runs = [], job = '', algorithm = '', running = false;
let strategy = 'BFS', mode = 'search', frame = 0, searchFrame = 0, timer = null, motionEnds = 0;
const depthLimits = { DLS: 40, IDS: 40 };
let replay = [], replayVersion = 0, replayLoading = false;
let baseline = null;
const replays = new Map();
let traceIndex = 0, traceData = null, traceVersion = 0;

async function request(url, options) {
  const response = await fetch(url, { ...options, headers: { Accept: 'application/json', ...options?.headers } });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('This address is not serving the AeroQuest API. Run START.bat or python app.py and open the URL printed in the terminal.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Python could not complete the request.');
  return data;
}

function status(id, message, error = false) {
  $(id).textContent = message;
  $(id).toggleAttribute('data-error', error);
}

function options(id, pairs, value = pairs[0]?.[0]) {
  $(id).replaceChildren(...pairs.map(([key, label]) => new Option(label, key)));
  if (value !== undefined) $(id).value = value;
}

const place = id => model.nodes[id][2];
const shortPlace = id => gates.includes(id) ? id : place(id);
const corridor = i => model.corridors[i].map(shortPlace).join(' ↔ ');
const bagCount = mask => mission.bags.filter((_, i) => mask & (1 << i)).length;
const bagBadge = bag => `<span class="bag-id" style="--bag-color:${bag.color}" title="${bag.name}">${bag.id}</span>`;
const bagBadges = mask => mission.bags.filter((_, i) => mask & (1 << i)).map(bagBadge).join(' ') || 'None';
const facts = entries => entries.map(([label, text]) => `<dt>${label}</dt><dd>${text}</dd>`).join('');
const initialState = () => [mission.start, 0, 0, 0, false];
const activeRun = () => runs.find(run => run.algorithm === algorithm);
const edgeKey = (a, b) => [a, b].sort().join('|');
const pathSignature = run => JSON.stringify(run.path.map(entry => entry.action));

function missionKey(config) {
  return JSON.stringify([config.name, config.start, config.capacity, config.restricted, config.bags.map(bag => [bag.id, bag.gate, bag.screen])]);
}

function stateFacts([location, carried, screened, delivered, permit]) {
  return [
    ['Location', place(location)], ['Carried', bagBadges(carried)], ['Screened', bagBadges(screened)],
    ['Delivered', bagBadges(delivered)], ['Permit', !mission.restricted ? 'Not required' : permit ? 'Granted' : 'Not granted'],
  ];
}

function setup() {
  const presets = Object.keys(model.scenarios).filter(name => name !== quick);
  options('scenario', [[quick, quick], ['custom', 'Custom mission'],
    ...presets.map(name => [name, missionLabels[name] ?? name])], quick);
  $('depth-limit').max = model.maxDepth;
  describeAlgorithm();
  loadPreset(quick);
}

function loadPreset(name) {
  if (name === 'custom') {
    $('customize-mission').open = true;
    updateMission();
    return;
  }
  const preset = model.scenarios[name];
  const indices = preset.bag === undefined ? model.bags.slice(0, preset.count).map((_, i) => i) : [preset.bag];
  draft = {
    name, start: preset.start, capacity: preset.capacity, restricted: preset.restricted,
    closed: [...preset.closed], screening: [...preset.screening],
    deliveries: indices.map(bag => ({ bag, gate: preset.destination ?? model.bags[bag].gate })),
  };
  baseline = null;
  updateMission();
}

function renderSetup() {
  const count = draft.deliveries.length;
  const starts = Object.keys(model.nodes).filter(id => !draft.restricted || !model.restricted.includes(id));
  options('start', starts.map(id => [id, shortPlace(id)]), draft.start);
  draft.capacity = Math.min(count, draft.capacity);
  $('capacity-field').hidden = count === 1;
  options('capacity', Array.from({ length: count }, (_, i) => [i + 1, i + 1]), draft.capacity);
  $('restricted').checked = draft.restricted;
  $('add-suitcase').hidden = count === model.bags.length;
  const selected = new Set(draft.deliveries.map(delivery => delivery.bag));
  $('delivery-settings').innerHTML = draft.deliveries.map(({ bag, gate }, i) => {
    const choices = model.bags.flatMap((item, index) => index === bag || !selected.has(index)
      ? [`<option value="${index}" ${index === bag ? 'selected' : ''}>${item.name}</option>`] : []);
    return `<div class="delivery-row">
      ${choices.length > 1 ? `<label><span>${count > 1 ? `Suitcase ${i + 1}` : 'Suitcase'}</span><select id="delivery-bag-${i}" data-bag-slot="${i}">${choices.join('')}</select></label>`
        : `<strong class="bag-name">${model.bags[bag].name}</strong>`}
      <label>Destination<select id="delivery-gate-${i}" data-gate-slot="${i}">${gates.map(place => `<option ${place === gate ? 'selected' : ''}>${place}</option>`).join('')}</select></label>
      ${count > 1 ? `<button type="button" data-remove-slot="${i}" title="Remove ${model.bags[bag].name.toLowerCase()}" aria-label="Remove ${model.bags[bag].name.toLowerCase()}">Remove</button>` : ''}
    </div>`;
  }).join('');
  $('screening-controls').innerHTML = draft.deliveries.map(({ bag }) =>
    `<label class="checkbox"><input id="screen-${bag}" type="checkbox" data-screen-bag="${bag}" ${draft.screening[bag] ? 'checked' : ''}> ${count === 1 ? 'Screen this suitcase at security' : `Screen the ${model.bags[bag].name.toLowerCase()}`}</label>`).join('');
  $(count === 1 ? 'single-screening' : 'advanced-screening').append($('screening-controls'));
  refreshCorridors();
}

function updateMission(restoreFocus = '') {
  const focused = document.activeElement?.id;
  renderSetup();
  const { name, ...configuration } = draft;
  const overrides = { ...configuration, count: draft.deliveries.length };
  const bags = draft.deliveries.map(({ bag, gate }) =>
    ({ ...model.bags[bag], gate, screen: draft.screening[bag] }));
  mission = { name, ...overrides, bags, overrides };
  if (baseline && baseline.key !== missionKey(mission)) baseline = null;
  const destinations = bags.map(bag => `${bag.name.toLowerCase()} to ${bag.gate}`);
  const deliveries = new Intl.ListFormat('en', { type: 'conjunction' }).format(destinations);
  $('mission-description').textContent = bags.length === 1
    ? `From ${shortPlace(mission.start)}, pick up the ${bags[0].name.toLowerCase()} at ${shortPlace(bags[0].origin)} and deliver it to ${bags[0].gate}.`
    : `From ${shortPlace(mission.start)}, pick up at ${shortPlace(bags[0].origin)} and deliver the ${deliveries}.`;
  terminal = mountMap($('sim-map'), model, mission);
  $('closure-key').hidden = !mission.closed.length;
  status('map-hint', mission.closed.length ? `The search will avoid ${number(mission.closed.length)} closed ${mission.closed.length === 1 ? 'corridor' : 'corridors'}.`
    : 'Select a corridor on the map to close or reopen it.');
  if (restoreFocus) $('sim-map').querySelector(restoreFocus)?.focus({ preventScroll: true });
  else if (focused) $(focused)?.focus({ preventScroll: true });
  clearResults();
}

function refreshCorridors() {
  const preferred = $('corridor-choice').value || '0';
  options('corridor-choice', model.corridors.map((_, i) => [i, `${corridor(i)}${draft.closed.includes(i) ? ' (closed)' : ''}`]), preferred);
  $('toggle-corridor').textContent = draft.closed.includes(+preferred) ? 'Reopen' : 'Close';
  $('closed-corridors').textContent = draft.closed.length ? `Closed: ${draft.closed.map(corridor).join(', ')}` : 'All corridors are open.';
}

function toggleCorridor(index, fromKeyboard = false) {
  const run = activeRun();
  if (run?.path.length) baseline = { key: missionKey(mission), closed: mission.closed, run };
  const wasClosed = draft.closed.includes(index);
  draft.closed = wasClosed ? draft.closed.filter(i => i !== index) : [...draft.closed, index].sort((a, b) => a - b);
  $('corridor-choice').value = index;
  updateMission(fromKeyboard ? `[data-corridor="${index}"]` : '');
  status('map-hint', `${corridor(index)} ${wasClosed ? 'reopened' : 'closed'}.`);
}

function mapClick(target, fromKeyboard = false) {
  if (running) return;
  const edge = target.closest('[data-corridor]');
  if (edge) {
    toggleCorridor(+edge.dataset.corridor, fromKeyboard);
    return;
  }
  const node = target.closest('[data-location]');
  if (!node) return;
  const id = node.dataset.location;
  const destination = draft.deliveries.length === 1 && gates.includes(id);
  if (destination) {
    if (draft.deliveries[0].gate === id) return;
    draft.deliveries[0].gate = id;
  } else {
    if (draft.restricted && model.restricted.includes(id)) {
      status('map-hint', `${shortPlace(id)} requires a permit. Choose another starting point.`);
      return;
    }
    if (draft.start === id) return;
    draft.start = id;
  }
  updateMission(fromKeyboard ? `[data-location="${id}"]` : '');
  status('map-hint', `${destination ? 'Destination' : 'Starting location'} set to ${shortPlace(id)}.`);
}

function renderManifest([location, carried, screened, delivered]) {
  $('manifest').innerHTML = mission.bags.map((bag, i) => {
    const bit = 1 << i;
    const done = delivered & bit;
    const loaded = carried & bit;
    const progress = done ? 'Delivered' : loaded ? 'Carried' : 'At pickup';
    const security = screened & bit ? 'Screened' : bag.screen ? 'Screening required' : '';
    const permit = mission.restricted && model.restricted.includes(bag.gate) ? 'Permit required' : '';
    const detail = [progress, security, permit].filter(Boolean).join(' · ');
    return `<li>${bagBadge(bag)}<span class="bag-info"><strong>${bag.name} → ${bag.gate}</strong><small class="${done ? 'delivered' : ''}">${detail}</small></span></li>`;
  }).join('');
  const count = bagCount(delivered);
  $('delivery-count').textContent = `${count} of ${mission.count} delivered`;
  $('delivered-progress').max = mission.count;
  $('delivered-progress').value = count;
  $('robot-facts').innerHTML = facts([
    ['Robot', shortPlace(location)], ['Load', `${bagCount(carried)} / ${mission.capacity} aboard`],
    ['Permit', !mission.restricted ? 'Not required' : currentRobotState()[4] ? 'Granted' : 'Not granted'],
  ]);
}

function actionLabel([kind, target]) {
  if (kind === 'start') return 'Initial state';
  if (kind === 'move') return `Move to ${shortPlace(target)}`;
  if (kind === 'permit') return 'Obtain access permit';
  return `${{ pick: 'Pick up', screen: 'Screen', deliver: 'Deliver' }[kind]} the ${mission.bags[target].name.toLowerCase()}`;
}

function explain(path, index) {
  const { state, action: [kind, target] } = path[index];
  const location = shortPlace(state[0]);
  if (kind === 'start') return `Robot ready at ${location}.`;
  if (kind === 'permit') {
    const nextGate = path.slice(index + 1).find(entry => entry.action[0] === 'deliver' && model.restricted.includes(entry.state[0]));
    return nextGate ? `Getting a permit to deliver baggage to ${shortPlace(nextGate.state[0])}.` : 'Getting an access permit for the restricted area.';
  }
  if (kind === 'move') {
    const service = path.slice(index + 1).find(entry => entry.action[0] !== 'move');
    if (service?.action[0] === 'screen') {
      return state[0] === 'Security' ? 'At Security to screen the suitcase.' : `Moving through ${location} on the way to Security.`;
    }
    const from = path[index - 1].state[0];
    const blockedAhead = model.corridors.some(([a, b], i) =>
      mission.closed.includes(i) && [a, b].includes(from) && [a, b].includes(service?.state[0]));
    if (blockedAhead) return `Taking the route via ${location} because the direct corridor is closed.`;
    return `Moving toward ${location}.`;
  }
  const bag = mission.bags[target].name.toLowerCase();
  if (kind === 'pick') return `Collecting the ${bag}.`;
  if (kind === 'screen') return `Screening the ${bag}.`;
  return `Delivered the ${bag} to ${location}.`;
}

function failureReason(run) {
  if (run.status === 'cutoff') return `No solution within depth ${run.iterations.at(-1).limit}. Deeper states were left unexplored.`;
  if (run.status !== 'failure') return `${statusNames[run.status]}. The search could not determine whether a route exists.`;
  const reachable = new Set([mission.start]);
  let previousSize;
  do {
    previousSize = reachable.size;
    model.corridors.forEach(([a,b], i) => {
      if (mission.closed.includes(i)) return;
      if (reachable.has(a)) reachable.add(b);
      if (reachable.has(b)) reachable.add(a);
    });
  } while (reachable.size > previousSize);
  const required = mission.bags.flatMap(bag => [bag.origin, bag.gate, ...(bag.screen ? ['Security'] : [])]);
  if (mission.restricted && mission.bags.some(bag => model.restricted.includes(bag.gate))) required.push('Permit office');
  const isolated = required.find(id => !reachable.has(id));
  return isolated ? `No route: closed corridors disconnect ${shortPlace(isolated)} from the start.`
    : 'No legal delivery route remains under the current corridor and access rules.';
}

function describeAlgorithm() {
  $('algorithm').value = strategy;
  $('strategy-hint').textContent = $('algorithm').selectedOptions[0].dataset.hint;
  $('depth-field').hidden = !(strategy in depthLimits);
  if (strategy in depthLimits) {
    $('depth-label').textContent = strategy === 'DLS' ? 'Maximum actions in a route' : 'Maximum route length across retries';
    $('depth-limit').value = depthLimits[strategy];
  }
}

function stopPlayback() {
  clearTimeout(timer);
  timer = null;
}

function currentRobotState() {
  return mode === 'robot' ? activeRun()?.path[frame]?.state || initialState() : initialState();
}

const playbackLimit = () => mode === 'robot' ? activeRun()?.length || 0 : replay.length;
const playbackIndex = () => mode === 'robot' ? frame : searchFrame;
const readyToDeliver = () => mode === 'search' && replay.length > 0 && searchFrame === replay.length && Boolean(activeRun()?.path.length);

function renderControls() {
  const last = playbackLimit();
  const index = playbackIndex();
  $('run').disabled = running || replayLoading;
  $('run').textContent = running ? 'Searching…' : timer !== null ? 'Pause' : readyToDeliver() ? 'Resume'
    : index === last && last ? 'Replay' : index ? 'Resume' : 'Start simulation';
  $('restart').hidden = running || !last || (!index && mode === 'search');
  $('next').hidden = running || !last || (index === last && !readyToDeliver());
  $('timeline-details').hidden = !last;
  $('step').max = last;
  $('step').value = index;
  $('step-label').textContent = last ? mode === 'search'
    ? `${number(index ? replay[index - 1].through + 1 : 0)} / ${number(activeRun().expanded)} expanded`
    : `Action ${index} of ${last}` : '';
}

function displayBaseline(current = []) {
  const available = baseline && baseline.closed.join() !== mission.closed.join();
  $('baseline-controls').hidden = !available;
  const shown = available && $('show-baseline').checked;
  $('baseline-key').hidden = !shown;
  terminal.setBaseline(shown ? baseline.run.path : [], current);
  if (!available) return;
  const previous = baseline.run;
  const same = runs.find(record => record.algorithm === previous.algorithm);
  let message = `Before change · ${previous.algorithm}, ${previous.length} actions.`;
  if (same?.status === 'success') {
    const difference = same.length - previous.length;
    message += ` After · ${same.length} actions${pathSignature(same) === pathSignature(previous) ? ', same route' : difference ? ` (${difference > 0 ? '+' : ''}${difference})` : ', different route'}.`;
  } else if (same) {
    message += ` After · ${statusNames[same.status]}.`;
  } else {
    message += ` Run ${previous.algorithm} again to compare the same strategy.`;
  }
  $('baseline-status').textContent = message;
}

function explainExpansion(run, shown, completed) {
  if (completed && run.path.length) {
    return 'A valid route has been found. The robot will now follow it.';
  }
  if (completed) return failureReason(run);
  const previous = replay[searchFrame - 2];
  if (run.algorithm === 'BFS') {
    if (!shown.depth) return `BFS starts at ${shortPlace(shown.state[0])} and checks nearby options first.`;
    const distance = `${shown.depth} ${shown.depth === 1 ? 'action' : 'actions'} away`;
    return previous?.depth !== shown.depth
      ? `BFS is checking all possibilities ${distance} from the start.`
      : `BFS checks another possibility ${distance}, at ${shortPlace(shown.state[0])}.`;
  }
  if (run.algorithm === 'IDS' && previous?.limit !== shown.limit) {
    const allowance = `${shown.limit} ${shown.limit === 1 ? 'action' : 'actions'}`;
    return previous
      ? `IDS tries again from the start, now allowing up to ${allowance}.`
      : 'IDS checks the starting point first, before allowing any actions.';
  }
  if (shown.boundary) return `The search reached its limit of ${shown.limit} actions. This branch stops here.`;
  if (shown.parent !== null && shown.parent !== shown.through - 1) {
    return `The search returned to an earlier choice and tried a different branch at ${shortPlace(shown.state[0])}.`;
  }
  if (shown.backtracks) return `The search tried earlier branches before reaching ${shortPlace(shown.state[0])}.`;
  if (shown.boundaries) return `Some branches reached the action limit. The search is now checking ${shortPlace(shown.state[0])}.`;
  if (shown.parent === null) return `Starts at ${shortPlace(shown.state[0])}.`;
  return `The search follows this branch through ${shortPlace(shown.state[0])} before trying another.`;
}

function renderSearchState(run, shown) {
  $('live-details').hidden = !shown;
  if (!shown || !$('live-details').open) return;
  const arrival = action => action[0] === 'move' ? 'Move' : actionLabel(action);
  $('current-location').textContent = `#${number(shown.through + 1)} · ${shortPlace(shown.state[0])} · ${arrival(shown.action)}`;
  $('inspection').innerHTML = stateFacts(shown.state).slice(1).map(([label, body]) => `<div><dt>${label}</dt><dd>${body}</dd></div>`).join('');
  const waiting = shown.frontier.slice(0, 3);
  const collection = run.algorithm === 'BFS' ? 'queue' : 'stack';
  $('live-pending').textContent = shown.pending ? `${waiting.length} of ${number(shown.pending)} · ${collection}` : 'Empty';
  $('live-pending').title = shown.limit === null ? '' : 'The search can skip a state it reached earlier at a shallower depth.';
  $('live-frontier').innerHTML = waiting.length ? waiting.map(([state, depth], i) => {
    const [, carried, screened, delivered, permit] = state;
    const flags = [
      carried ? `Carrying ${bagBadges(carried)}` : '',
      screened ? `Screened ${bagBadges(screened)}` : '',
      delivered ? `Delivered ${bagBadges(delivered)}` : '',
      permit ? 'Permit granted' : '',
    ].filter(Boolean);
    return `<li><span>${i + 1}</span><div><strong>${shortPlace(state[0])}</strong><small>${flags.join(' · ') || 'Empty load'}</small></div><span>Depth ${depth}</span></li>`;
  }).join('') : '<li class="empty-event">No states remain in the frontier.</li>';
  $('live-order').textContent = shown.first === shown.through ? 'In recorded order' : `Replay grouped #${number(shown.first + 1)}–${number(shown.through + 1)}`;
  $('live-recent').innerHTML = shown.recent.map(entry => `<li${entry.index === shown.through ? ' class="current-event" aria-current="step"' : ''}>
    <span>#${number(entry.index + 1)}</span><div><strong>${shortPlace(entry.state[0])}</strong><small>${arrival(entry.action)}</small></div><span>Depth ${entry.depth}</span></li>`).join('');
}

function renderPlayback(duration = 0) {
  const run = activeRun();
  const route = run?.path || [];
  const shown = mode === 'search' && searchFrame ? replay[searchFrame - 1] : null;
  const completedSearch = shown && searchFrame === replay.length;
  const state = currentRobotState();
  const locations = new Set();
  const moves = new Set();
  if (shown) {
    for (let i = searchFrame - 1; i >= 0 && replay[i].limit === shown.limit; i--) {
      replay[i].locations.forEach(location => locations.add(location));
      replay[i].moves.forEach(([a,b]) => moves.add(edgeKey(a,b)));
    }
    if (completedSearch) route.forEach((entry, i) => {
      if (entry.action[0] === 'move') moves.delete(edgeKey(route[i - 1].state[0], entry.state[0]));
    });
  }
  terminal.setExploration(locations, moves, shown?.state[0]);
  const visibleRoute = mode === 'robot' || completedSearch ? route : [];
  terminal.setRoute(visibleRoute);
  for (const marker of document.querySelectorAll('.search-key')) marker.hidden = !shown;
  for (const marker of document.querySelectorAll('.route-key')) marker.hidden = !visibleRoute.length;
  displayBaseline(visibleRoute);
  motionEnds = performance.now() + duration;
  terminal.setState(state, duration);
  const delivery = mode === 'robot';
  $('delivery-view').hidden = !delivery;
  if (delivery && $('delivery-view').open) renderManifest(state);
  renderSearchState(run, searchFrame ? replay[searchFrame - 1] : null);
  $('phase').hidden = !shown && !delivery;
  $('phase').classList.toggle('delivery', delivery);
  $('phase').textContent = delivery ? 'Delivery' : `${run?.algorithm || strategy} search`;
  if (mode === 'robot') {
    $('action').textContent = frame === run.length
      ? explain(route, frame) + (mission.count > 1 ? ' All deliveries are complete.' : '')
      : frame ? explain(route, frame) : 'The robot will follow the green route and carry out the planned actions.';
  } else if (shown) {
    $('action').textContent = explainExpansion(run, shown, completedSearch);
  } else {
    $('action').textContent = !run || replay.length ? ''
      : replayLoading ? 'Loading the recorded search…' : failureReason(run);
  }
  renderResult(run, delivery ? frame === route.length - 1 : Boolean(run && !route.length && (completedSearch || !run.expanded)));
  renderControls();
}

function stepTo(index, smooth = false) {
  index = Math.max(0, Math.min(playbackLimit(), index));
  if (mode === 'robot') frame = index;
  else searchFrame = index;
  renderPlayback(mode === 'robot' && smooth ? 510 / +$('speed').value : 0);
}

function play() {
  const last = playbackLimit();
  if (!last || running) return;
  stopPlayback();
  if (readyToDeliver()) {
    selectMode('robot');
    play();
    return;
  }
  if (playbackIndex() === last) stepTo(0);
  const tick = () => {
    const next = playbackIndex() + 1;
    const speed = +$('speed').value;
    const newIteration = mode === 'search' && replay[next - 1].limit !== replay[next - 2]?.limit;
    const interval = mode === 'robot' ? 720 : newIteration ? 600 : 230;
    if (next < last) {
      timer = setTimeout(tick, interval / speed);
    } else if (mode === 'search' && activeRun().path.length) {
      timer = setTimeout(() => { selectMode('robot'); play(); }, 1300 / speed);
    } else {
      timer = null;
    }
    stepTo(next, true);
  };
  timer = setTimeout(tick, Math.max(80, motionEnds - performance.now()));
  renderControls();
}

function selectMode(next) {
  stopPlayback();
  mode = next;
  if (next === 'robot') frame = 0;
  renderPlayback();
}

async function selectRecorded(name, preferredMode = 'search') {
  stopPlayback();
  algorithm = name;
  $('trace-algorithm').value = name;
  const run = activeRun();
  traceIndex = 0;
  traceData = null;
  traceVersion++;
  frame = searchFrame = 0;
  replay = [];
  replayLoading = Boolean(run?.expanded);
  const version = ++replayVersion;
  $('action-plan').innerHTML = (run?.path || []).map((_, i) => `<li>${explain(run.path, i)}</li>`).join('');
  selectMode(run?.path.length ? preferredMode : 'search');
  renderComparison();
  refreshTrace();
  if (!replayLoading) return;
  try {
    if (!replays.has(name)) {
      const params = new URLSearchParams({ job, algorithm: name });
      const pending = request('/api/replay?' + params).catch(error => {
        if (replays.get(name) === pending) replays.delete(name);
        throw error;
      });
      replays.set(name, pending);
    }
    const data = await replays.get(name);
    if (version !== replayVersion) return;
    replay = data;
    replayLoading = false;
    if (mode === 'search') renderPlayback();
  } catch (error) {
    if (version !== replayVersion) return;
    replayLoading = false;
    renderControls();
    status('sim-status', error.message, true);
  }
}

function syncRuns(preferred) {
  replays.clear();
  const choices = runs.map(run => [run.algorithm, run.algorithm]);
  options('trace-algorithm', choices, preferred);
  $('search-empty').hidden = Boolean(choices.length);
  $('search-content').hidden = !choices.length;
  $('export').href = '/api/export?' + new URLSearchParams({ job });
  return selectRecorded(preferred);
}

function clearResults() {
  runs = [];
  job = '';
  for (const id of ['live-details', 'delivery-view', 'timeline-details']) $(id).open = false;
  status('sim-status', '');
  status('compare-status', '');
  syncRuns('');
}

function setBusy(busy) {
  running = busy;
  $('mission-setup').disabled = $('compare').disabled = busy;
  renderControls();
}

async function runSearch(all) {
  if (running) return;
  if (strategy in depthLimits) {
    if (!$('depth-limit').reportValidity()) return;
    depthLimits[strategy] = +$('depth-limit').value;
  }
  stopPlayback();
  frame = searchFrame = 0;
  selectMode('search');
  const name = strategy;
  const output = all ? 'compare-status' : 'sim-status';
  setBusy(true);
  status(output, mission.closed.length ? 'Searching for a route around the closed corridors…' : 'Searching in Python…');
  let completed = false;
  try {
    const data = await request('/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenario: mission.name, overrides: mission.overrides,
        algorithms: all ? model.algorithms : [name], dlsLimit: depthLimits.DLS, idsLimit: depthLimits.IDS,
      }),
    });
    runs = data.results;
    job = data.job;
    await syncRuns(name);
    if (all) status(output, 'Comparison complete.');
    if (all) status('sim-status', '');
    else if (!$('sim-status').hasAttribute('data-error')) status('sim-status', '');
    if (mission.closed.length) {
      status('map-hint', `${mission.closed.length} closed ${mission.closed.length === 1 ? 'corridor' : 'corridors'}. Select a barrier to reopen its corridor.`);
    }
    completed = true;
  } catch (error) {
    status(output, error.message, true);
  } finally {
    setBusy(false);
  }
  if (completed && !all) {
    if ($('sim-map').getBoundingClientRect().bottom > window.innerHeight) {
      const target = matchMedia('(max-width: 770px)').matches ? document.querySelector('.stagebar') : $('sim-map');
      target.scrollIntoView({ block: 'start' });
    }
    play();
  }
}

function renderResult(run, finished) {
  const comparing = runs.length === model.algorithms.length;
  const result = run && finished && !comparing;
  $('single-result').hidden = !result;
  $('result-route').hidden = !finished || !run?.path.length;
  if (!$('result-route').hidden) {
    const places = run.path.filter(entry => ['start', 'move'].includes(entry.action[0])).map(entry => shortPlace(entry.state[0]));
    $('result-route').textContent = `Route taken · ${places.join(' → ')}`;
  }
  if (!result) return;
  const values = [
    ['Result', run.path.length ? 'Mission completed' : statusNames[run.status]], ['Actions', run.length ?? '—'], ['States explored', number(run.expanded)],
    ['Path cost', run.cost ?? '—'], ['Time', `${number(run.ms)} ms`],
  ];
  $('single-result').innerHTML = values.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
}

function renderComparison() {
  const comparing = runs.length === model.algorithms.length;
  $('comparison-results').hidden = !comparing;
  if (!comparing) return;
  const row = run => [
    statusNames[run.status],
    number(run.expanded), run.length ?? '—', run.cost ?? '—', number(run.ms),
  ];
  $('comparison-table').innerHTML = model.algorithms.map(name => {
    const run = runs.find(result => result.algorithm === name);
    const values = run ? row(run) : ['—', '—', '—', '—', '—'];
    const button = run ? `<button type="button" data-recording="${name}" aria-label="View ${name} ${run.path.length ? 'route' : 'search'}">${run.path.length ? 'View route' : 'View search'}</button>` : '—';
    return `<tr class="${name === algorithm ? 'active' : ''}"><th scope="row">${name}</th>${values.map(value => `<td>${value}</td>`).join('')}<td>${button}</td></tr>`;
  }).join('');
  const observations = [];
  const plans = new Map();
  const solved = runs.filter(run => run.path.length);
  for (const run of solved) {
    const signature = pathSignature(run);
    if (!plans.has(signature)) plans.set(signature, []);
    plans.get(signature).push(run);
  }
  let shared = false;
  for (const matches of plans.values()) {
    if (matches.length < 2) continue;
    shared = true;
    const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(matches.map(run => run.algorithm));
    const counts = matches.map(run => `${run.algorithm} ${number(run.expanded)}`).join(', ');
    observations.push(`${names} returned the same ${matches[0].length}-action plan. Expansions: ${counts}.`);
  }
  if (shared) observations.push('They can reach the same plan because they work with the same legal actions, even when their search order differs.');
  if (plans.size > 1) {
    const lengths = solved.map(run => run.length);
    observations.push(Math.min(...lengths) === Math.max(...lengths)
      ? `Different plans used the same ${lengths[0]} actions.`
      : `The plans range from ${Math.min(...lengths)} to ${Math.max(...lengths)} actions. Search order affects which goal state is reached first.`);
  }
  const ids = runs.find(run => run.algorithm === 'IDS');
  if (ids.iterations.length > 1) observations.push(`IDS retried with ${ids.iterations.length} depth limits and revisited ${number(ids.expanded - ids.unique)} states.`);
  for (const run of runs) if (run.status === 'cutoff') observations.push(`${run.algorithm} stopped at depth ${run.iterations.at(-1).limit} with states left to explore.`);
  if (runs.every(run => run.status === 'failure')) observations.unshift('All four exhausted the reachable states without a solution.');
  $('observations').textContent = observations.join(' ') || 'The table shows the measured outcomes for this mission.';
}

function traceRun() {
  return runs.find(run => run.algorithm === $('trace-algorithm').value);
}

async function refreshTrace() {
  const run = traceRun();
  if (!run || !$('trace-details').open) return;
  $('trace-error').hidden = true;
  $('trace-stats').textContent = [
    `${run.algorithm} · ${statusNames[run.status]}`, `${number(run.unique)} unique states inspected`,
    `${number(run.generated)} generated`, `peak frontier ${number(run.peak)}`, `maximum depth ${run.depth}`,
  ].join(' · ');
  if (!run.expanded) {
    $('trace-error').hidden = false;
    status('trace-error', 'No expansions were recorded for this run.');
    $('trace-rows').replaceChildren();
    $('tree').replaceChildren();
    return;
  }
  if (traceData?.index === traceIndex && traceData?.algorithm === run.algorithm) {
    renderTrace(run, traceData);
    return;
  }
  const version = ++traceVersion;
  const index = traceIndex;
  try {
    const params = new URLSearchParams({ job, algorithm: run.algorithm, index });
    const data = await request('/api/trace?' + params);
    if (version !== traceVersion) return;
    traceData = { ...data, index, algorithm: run.algorithm };
    renderTrace(run, traceData);
  } catch (error) {
    if (version !== traceVersion) return;
    $('trace-error').hidden = false;
    status('trace-error', error.message, true);
  }
}

function selectExpansion(index) {
  const run = traceRun();
  if (!run || !Number.isInteger(index) || index < 0 || index >= run.expanded) return;
  traceIndex = index;
  refreshTrace();
}

function renderTrace(run, data) {
  const { index, offset, events } = data;
  const [state, depth, , action, limit, pending, preview] = events[index - offset];
  const solution = new Set(run.path.map(entry => entry.traceIndex));
  $('trace-depth').textContent = `· Depth ${depth}${limit === null ? '' : ` / limit ${limit}`}`;
  $('current-state').innerHTML = facts([['Incoming action', actionLabel(action)], ...stateFacts(state)]);
  $('frontier-size').textContent = pending ? `· Next ${preview.length} of ${number(pending)} pending` : '· Empty';
  $('frontier').innerHTML = preview.map(([candidate, candidateDepth]) =>
    `<li>${shortPlace(candidate[0])} · Depth ${candidateDepth} · Carried ${bagBadges(candidate[1])} · Screened ${bagBadges(candidate[2])} · Delivered ${bagBadges(candidate[3])} · Permit ${candidate[4] ? 'yes' : 'no'}</li>`).join('');
  $('trace-number').max = run.expanded;
  $('trace-number').value = index + 1;
  $('trace-previous').disabled = index === 0;
  $('trace-next').disabled = index === run.expanded - 1;
  $('page-previous').disabled = offset === 0;
  $('page-next').disabled = offset + model.pageSize >= run.expanded;
  $('page-label').textContent = `Expansions ${number(offset + 1)}–${number(offset + events.length)} of ${number(run.expanded)}`;
  $('iterations').innerHTML = run.iterations.map(item => `<button type="button" data-index="${item.first}" ${item.limit === limit ? 'aria-current="step"' : ''} ${item.count ? '' : 'disabled'} title="${statusNames[item.status]}">Limit ${item.limit} · ${number(item.count)}</button>`).join('');
  $('trace-rows').innerHTML = events.map(([candidate, d, , edge, , , , boundary], i) => {
    const position = offset + i;
    const markers = [position === index ? 'Current' : position < index ? 'Explored' : '', solution.has(position) ? 'Solution' : '', boundary ? 'Depth boundary' : ''].filter(Boolean);
    return `<tr class="${position === index ? 'current' : solution.has(position) ? 'active' : ''}"><td><button type="button" data-index="${position}">${number(position + 1)}</button></td><td>${shortPlace(candidate[0])}</td><td>${d}</td><td>${actionLabel(edge)}</td><td>${markers.join(' · ') || '—'}</td></tr>`;
  }).join('');
  if ($('tree-details').open) renderTree(run, data, solution);
}

function treeNode(index, event, solution, selected = false) {
  const [state, depth, parent] = event;
  const goal = state[3] === (1 << mission.count) - 1;
  const marks = [parent === null ? 'Initial' : goal ? 'Goal' : 'Expanded', solution.has(index) ? 'Solution' : ''].filter(Boolean);
  const css = `tree-node${selected ? ' selected' : ''}${solution.has(index) ? ' on-path' : ''}`;
  const content = `<small>#${number(index + 1)} · Depth ${depth} · ${marks.join(' · ')}</small><strong>${place(state[0])}</strong>
    <span class="tree-state">${stateFacts(state).slice(1).map(([label, value]) => `${label} · ${value}`).join('<br>')}</span>`;
  return selected ? `<div class="${css}">${content}</div>` : `<button type="button" class="${css}" data-index="${index}">${content}</button>`;
}

function renderTree(run, { index, offset, events, parent, children, childCount }, solution) {
  const event = events[index - offset];
  const root = run.iterations.find(item => item.limit === event[4])?.first ?? 0;
  $('tree-root').disabled = index === root;
  $('tree-root').dataset.index = root;
  const goal = run.path.at(-1)?.traceIndex;
  $('tree-goal').disabled = goal === undefined || index === goal;
  $('tree-goal').dataset.index = goal ?? 0;
  const previous = parent ? `<div class="tree-level">${treeNode(...parent, solution)}</div><div class="tree-edge">${actionLabel(event[3])} ↓</div>` : '';
  const successors = children.map(([id, child]) => `<div class="tree-branch"><span class="tree-edge">${actionLabel(child[3])} ↓</span>${treeNode(id, child, solution)}</div>`).join('');
  $('tree').innerHTML = previous + treeNode(index, event, solution, true) + `<div class="tree-level">${successors}</div>`;
  $('tree-note').textContent = childCount ? `Showing ${children.length} of ${childCount} recorded children.` : 'No child expansions were recorded.';
}


function bind() {
  $('scenario').onchange = event => loadPreset(event.target.value);
  $('start').onchange = event => { draft.start = event.target.value; updateMission(); };
  $('capacity').onchange = event => { draft.capacity = +event.target.value; updateMission(); };
  $('restricted').onchange = event => {
    draft.restricted = event.target.checked;
    const moved = draft.restricted && model.restricted.includes(draft.start);
    if (moved) draft.start = 'Sorting';
    updateMission();
    if (moved) status('map-hint', 'Start moved to Baggage Sorting because the previous station requires a permit.');
  };
  $('delivery-settings').onchange = ({ target }) => {
    if (target.hasAttribute('data-bag-slot')) draft.deliveries[+target.dataset.bagSlot].bag = +target.value;
    else if (target.hasAttribute('data-gate-slot')) draft.deliveries[+target.dataset.gateSlot].gate = target.value;
    else return;
    updateMission();
  };
  $('delivery-settings').onclick = event => {
    const button = event.target.closest('[data-remove-slot]');
    if (!button) return;
    const slot = +button.dataset.removeSlot;
    $('scenario').value = 'custom';
    draft.deliveries.splice(slot, 1);
    updateMission();
    $(`delivery-gate-${Math.min(slot, draft.deliveries.length - 1)}`).focus({ preventScroll: true });
  };
  $('add-suitcase').onclick = () => {
    const bag = model.bags.findIndex((_, index) => !draft.deliveries.some(delivery => delivery.bag === index));
    $('scenario').value = 'custom';
    draft.deliveries.push({ bag, gate: model.bags[bag].gate });
    updateMission();
    $(`delivery-gate-${draft.deliveries.length - 1}`).focus({ preventScroll: true });
  };
  $('screening-controls').onchange = ({ target }) => {
    draft.screening[+target.dataset.screenBag] = target.checked;
    updateMission();
  };
  $('corridor-choice').onchange = () => refreshCorridors();
  $('toggle-corridor').onclick = () => { if (!running) toggleCorridor(+$('corridor-choice').value); };
  $('sim-map').onclick = event => mapClick(event.target);
  $('sim-map').onkeydown = event => {
    if (['Enter', ' '].includes(event.key) && event.target.matches('[data-corridor], [data-location]')) {
      event.preventDefault();
      mapClick(event.target, true);
    }
  };
  $('algorithm').onchange = event => {
    strategy = event.target.value;
    describeAlgorithm();
    if (runs.length > 1) selectRecorded(strategy);
    else clearResults();
  };
  $('mission-form').onsubmit = event => {
    event.preventDefault();
    if (running || replayLoading) return;
    if (timer !== null) {
      stopPlayback();
      renderControls();
    } else if (playbackLimit()) {
      if (mode === 'robot' && frame === playbackLimit()) {
        frame = searchFrame = 0;
        selectMode('search');
      }
      play();
    } else runSearch(false);
  };
  $('compare').onclick = () => runSearch(true);
  $('comparison-table').onclick = event => {
    const button = event.target.closest('[data-recording]');
    if (!button || running) return;
    const run = runs.find(record => record.algorithm === button.dataset.recording);
    strategy = run.algorithm;
    describeAlgorithm();
    selectRecorded(run.algorithm, run.path.length ? 'robot' : 'search');
    $('sim-map').scrollIntoView({ block: 'start' });
  };
  $('show-baseline').onchange = () => {
    const route = mode === 'robot' || readyToDeliver() ? activeRun()?.path : [];
    displayBaseline(route);
  };
  $('depth-limit').onchange = () => {
    if (!$('depth-limit').checkValidity()) return;
    depthLimits[strategy] = +$('depth-limit').value;
    clearResults();
  };
  $('live-details').ontoggle = () => {
    if ($('live-details').open) renderSearchState(activeRun(), replay[searchFrame - 1]);
  };
  $('delivery-view').ontoggle = () => {
    if ($('delivery-view').open && mode === 'robot') renderManifest(currentRobotState());
  };
  $('restart').onclick = () => {
    frame = searchFrame = 0;
    selectMode('search');
    $('run').focus({ preventScroll: true });
  };
  $('next').onclick = () => {
    stopPlayback();
    if (readyToDeliver()) selectMode('robot');
    else stepTo(playbackIndex() + 1);
    if ($('next').hidden) $('run').focus({ preventScroll: true });
  };
  $('step').oninput = () => { stopPlayback(); stepTo(+$('step').value); };
  $('speed').onchange = () => { if (timer !== null) play(); };
  for (const id of ['trace-details', 'tree-details']) $(id).ontoggle = () => { if ($(id).open) refreshTrace(); };
  $('trace-algorithm').onchange = () => {
    traceIndex = 0;
    traceData = null;
    traceVersion++;
    refreshTrace();
  };
  $('trace-go').onclick = () => { if ($('trace-number').reportValidity()) selectExpansion(+$('trace-number').value - 1); };
  $('trace-number').onkeydown = event => { if (event.key === 'Enter') $('trace-go').click(); };
  $('trace-previous').onclick = () => selectExpansion(traceIndex - 1);
  $('trace-next').onclick = () => selectExpansion(traceIndex + 1);
  $('page-previous').onclick = () => { if (traceData) selectExpansion(traceData.offset - model.pageSize); };
  $('page-next').onclick = () => { if (traceData) selectExpansion(traceData.offset + model.pageSize); };
  for (const id of ['tree-root', 'tree-goal']) $(id).onclick = () => selectExpansion(+$(id).dataset.index);
  for (const id of ['iterations', 'trace-rows', 'tree']) $(id).onclick = event => {
    const button = event.target.closest('button[data-index]');
    if (button) selectExpansion(+button.dataset.index);
  };
}

try {
  model = await request('/api/model');
  if (model.application !== 'aeroquest-ai' || model.apiVersion !== 4) {
    throw new Error('This is an older AeroQuest server. Run python app.py and open the URL it prints.');
  }
  setup();
  bind();
  $('startup').hidden = true;
  for (const id of ['simulator', 'comparison', 'detailed-search', 'course']) $(id).hidden = false;
} catch (error) {
  status('startup', error.message, true);
}
