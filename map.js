const icons = {
  'Check-in': '<path d="M-12 5h24v5h-24zM-9 5V-3H9v8M-4-3v-5h8v5"/>',
  Sorting: '<path d="M-12 0h24v7h-24zM-9 7v4m18-4v4M-8 3h.1M-3 3h.1M3 3h.1M8 3h.1"/><rect x="-4" y="-8" width="8" height="7" rx="1"/>',
  Security: '<rect x="-11" y="-7" width="22" height="16" rx="3"/><path d="M-6 9v3m12-3v3M-6 0h12m-8-3 3 3-3 3"/>',
  'Permit office': '<rect x="-11" y="-7" width="22" height="15" rx="2"/><path d="M-7 4v-2a3 3 0 0 1 6 0v2M-4-3h.1M3-2h5M3 3h5"/>',
  Junction: '<path d="M-10 0h20m-4-4 4 4-4 4m-12-8-4 4 4 4M0-7v14"/>',
  gate: '<path d="M-11 1 11-7 5 10 0 3l-6 3 2-4zM0 3l11-10"/>',
  hall: '<path d="M-10-6v12m20-12v12M-5 0h10"/>',
  lock: '<rect x="-9" y="-1" width="18" height="12" rx="3"/><path d="M-5-1v-3a5 5 0 0 1 10 0v3M0 4v2"/>',
};
const mapLabels = { Security: 'Security', 'Permit office': 'Permit office', Junction: 'Gate junction', 'Restricted hall': 'Restricted hall' };

function seats(x, y, count, back = false) {
  return Array.from({ length: count }, (_, i) => {
    const left = x + i * 18;
    return `<g transform="translate(${left} ${y})"><rect width="14" height="13" rx="3"/><path d="M2 ${back ? 10 : 3}h10"/></g>`;
  }).join('');
}

function aircraft(x, y) {
  return `<g class="aircraft" transform="translate(${x} ${y}) rotate(90)">
    <path d="M0-38c5 1 7 12 7 16v11l23 19v7L7 5v17l10 9v5L0 31l-17 5v-5l10-9V5l-23 10V8l23-19v-11c0-4 2-15 7-16Z"/>
    <path d="M-4-25q4-3 8 0M0-19v37" class="aircraft-detail"/>
  </g>`;
}

function furnishings() {
  return `
    <defs>
      <pattern id="secure-fill" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0v12" stroke="#cb9c60" stroke-width="3" opacity=".22"/></pattern>
    </defs>
    <rect width="1000" height="530" fill="#dcebea"/>
    <path d="M900 0h100v530H900z" fill="#cadcdd"/>
    <path d="M979 16v498" stroke="#f3f7f5" stroke-width="2" stroke-dasharray="10 12"/>
    ${[101,253,408].map(y => `<path class="jet-bridge" d="M873 ${y}h28l13 11h13"/>${aircraft(942,y)}`).join('')}
    <rect x="26" y="28" width="867" height="474" rx="23" class="terminal-floor"/>
    <path class="terminal-glass" d="M49 29h273m231 0h289M27 98v88m0 124v112m199 79h271m224 0h128"/>
    <g class="room checkin-desk">
      <rect x="59" y="83" width="231" height="109" rx="14"/>
      <path d="M77 139h194v-21H77z" fill="#c2d8d5" stroke="#9ab5b5"/>
      <g transform="translate(95 104)">
        ${[0,60,120].map(x => `<g class="desk" transform="translate(${x} 0)"><rect width="23" height="17" rx="3"/><path d="M11 17v6M6 23h10"/><rect x="3" y="39" width="17" height="17" rx="6"/></g>`).join('')}
      </g>
    </g>
    <g class="room pickup-area">
      <rect x="55" y="287" width="153" height="58" rx="12"/>
      <rect class="carousel" x="70" y="295" width="124" height="24" rx="12"/>
    </g>
    <g class="room lounge">
      <rect x="55" y="369" width="196" height="93" rx="14"/>
      <g class="seats">${seats(76,401,7)}${seats(76,423,7,true)}</g>
      <text x="77" y="391">Lounge</text>
      <circle class="planter" cx="223" cy="423" r="12"/><path class="plant" d="M217 423q7-9 12 0-8 8-12 0Z"/>
    </g>
    <g class="seats gate-seats">${[101,253,408].map(y => seats(771,y-63,5)).join('')}</g>`;
}


function corridorMarkup(model, mission) {
  return model.corridors.map(([a, b], i) => {
    const [x, y, nameA] = model.nodes[a];
    const [u, v, nameB] = model.nodes[b];
    const closed = mission.closed.includes(i);
    const controlled = mission.restricted && (model.restricted.includes(a) || model.restricted.includes(b));
    const style = closed ? 'closed' : controlled ? 'controlled' : 'open';
    const center = `translate(${(x + u) / 2} ${(y + v) / 2}) rotate(${Math.atan2(v - y,u - x) * 180 / Math.PI})`;
    const line = `M${x} ${y}L${u} ${v}`;
    return `<g class="corridor ${style}" data-corridor="${i}" tabindex="0" role="button" aria-pressed="${closed}" aria-label="${closed ? 'Reopen' : 'Close'} corridor from ${nameA} to ${nameB}">
      <title>${closed ? 'Reopen' : 'Close'} corridor · ${nameA} to ${nameB}</title>
      <path d="${line}" class="corridor-edge"/><path d="${line}" class="corridor-fill"/><path d="${line}" class="corridor-center"/>
      <path d="${line}" class="corridor-hit"/>
      ${closed ? `<g class="block" transform="${center}"><rect x="-8" y="-18" width="16" height="36" rx="4"/><path d="M-4-11l8-5m-8 14 8-5m-8 14 8-5m-8 14 8-5"/></g>` : ''}
    </g>`;
  }).join('');
}

function stationMarkup(model, mission) {
  return Object.entries(model.nodes).map(([id, [x, y, label]]) => {
    const gate = id.startsWith('Gate');
    const restricted = mission.restricted && model.restricted.includes(id);
    const glyph = restricted ? 'lock' : gate ? 'gate' : icons[id] ? id : 'hall';
    const width = id === 'Restricted hall' ? 160 : gate ? 119 : 154;
    const pins = [mission.start === id ? 'START' : '', mission.bags.some(bag => bag.origin === id) ? 'PICKUP' : '', mission.bags.some(bag => bag.gate === id) ? 'DESTINATION' : ''].filter(Boolean);
    const instruction = gate && mission.count === 1 ? `Set destination to ${id}`
      : restricted ? `${label} · Permit required` : `Set starting location to ${label}`;
    return `<g class="station ${gate ? 'gate' : ''} ${restricted ? 'restricted' : ''}" data-location="${id}" transform="translate(${x} ${y})" tabindex="0" role="button" aria-label="${instruction}">
      <title>${instruction}</title>
      <rect class="station-room" x="${-width / 2}" y="-27" width="${width}" height="58" rx="8"/>
      ${restricted ? `<rect x="${-width / 2}" y="-27" width="${width}" height="58" rx="8" fill="url(#secure-fill)"/>` : ''}
      <g class="station-icon" transform="translate(0 -7)">${icons[glyph]}</g>
      <text class="station-label" y="20">${gate ? id : mapLabels[id] ?? label}</text>
      ${pins.map((pin, i) => {
        const left = pins.length > 1 ? -43 + i * 72 : 0;
        const pill = pin === 'DESTINATION' ? 88 : 59;
        return `<g class="map-pin ${pin.toLowerCase()}" transform="translate(${left} -30)"><rect x="${-pill / 2}" y="-13" width="${pill}" height="18" rx="5"/><text y="0">${pin}</text></g>`;
      }).join('')}
    </g>`;
  }).join('');
}

function suitcase(bag, showName = false) {
  return `<g class="suitcase" style="--bag-color:${bag.color}"><title>${bag.name}</title>
    <path d="M-4-7v-3h8v3" class="bag-handle"/><rect x="-13" y="-7" width="26" height="17" rx="4"/>
    <path d="M-6-4v11M6-4v11" class="bag-straps"/>
    ${showName ? `<text y="25">${bag.name}</text>` : ''}
  </g>`;
}

export function mountMap(container, model, mission) {
  const bags = mission.bags;
  container.innerHTML = `<svg class="terminal-svg" viewBox="0 0 1000 530" role="group" aria-label="Airport floor plan. Stations and corridors are interactive." xmlns="http://www.w3.org/2000/svg">
    ${furnishings()}
    ${corridorMarkup(model, mission)}
    <path class="baseline-line" d=""/><path class="explored-line" d=""/><path class="solution-line" d=""/>
    ${stationMarkup(model, mission)}
    <g class="floor-bags">${bags.map(bag => suitcase(bag, bags.length === 1)).join('')}</g>
    <g class="robot"><title>Baggage robot</title>
      <g transform="translate(0 -6)">
        <circle r="17" class="robot-halo"/>
        <rect x="-15" y="-8" width="6" height="16" rx="2" class="robot-wheel"/><rect x="9" y="-8" width="6" height="16" rx="2" class="robot-wheel"/>
        <rect x="-12" y="-13" width="24" height="27" rx="7" class="robot-body"/>
        <rect x="-8" y="-8" width="16" height="9" rx="3" class="robot-screen"/>
        <path d="M-5-3h1m8 0h1m-8 11h6" class="robot-lights"/>
      </g>
      <g class="robot-bags">${bags.map(bag => suitcase(bag)).join('')}</g>
    </g>
  </svg>`;
  const robot = container.querySelector('.robot');
  const floorBags = container.querySelectorAll('.floor-bags .suitcase');
  const robotBags = container.querySelectorAll('.robot-bags .suitcase');
  const stations = container.querySelectorAll('.station');
  const solution = container.querySelector('.solution-line');
  const baseline = container.querySelector('.baseline-line');
  const explored = container.querySelector('.explored-line');
  const movePath = ([from, to]) => {
    const [x, y] = model.nodes[from];
    const [u, v] = model.nodes[to];
    return `M${x} ${y}L${u} ${v}`;
  };
  const routeEdges = route => route.flatMap((entry, index) => entry.action[0] === 'move'
    ? [[route[index - 1].state[0], entry.state[0]]] : []);
  const key = edge => [...edge].sort().join('|');

  function setExploration(locations, moves, current) {
    explored.setAttribute('d', [...moves].map(key => movePath(key.split('|'))).join(' '));
    for (const station of stations) {
      station.classList.toggle('explored-station', locations.has(station.dataset.location));
      station.classList.toggle('current-station', station.dataset.location === current);
    }
  }

  function setState([position, carried, , delivered], duration = 0) {
    const [x, y] = model.nodes[position];
    robot.style.transitionDuration = `${duration}ms`;
    robot.style.transform = `translate(${x}px, ${y}px)`;
    let onRobot = 0;
    bags.forEach((bag, i) => {
      const loaded = Boolean(carried & (1 << i));
      const done = Boolean(delivered & (1 << i));
      const [bx, by] = model.nodes[done ? bag.gate : bag.origin];
      const bagX = bx + (i - (bags.length - 1) / 2) * 29;
      floorBags[i].style.display = loaded ? 'none' : '';
      floorBags[i].setAttribute('transform', `translate(${bagX} ${by + (done ? 41 : 54)})`);
      robotBags[i].style.display = loaded ? '' : 'none';
      if (loaded) {
        robotBags[i].setAttribute('transform', `translate(${-15 + (onRobot % 2) * 30} ${-25 - Math.floor(onRobot / 2) * 17})`);
        onRobot++;
      }
    });
  }

  setState([mission.start, 0, 0, 0, false]);
  return {
    setState, setExploration,
    setRoute: route => solution.setAttribute('d', routeEdges(route).map(movePath).join(' ')),
    setBaseline: (route, current = []) => {
      const shared = new Set(routeEdges(current).map(key));
      baseline.setAttribute('d', routeEdges(route).filter(edge => !shared.has(key(edge))).map(movePath).join(' '));
    },
  };
}
