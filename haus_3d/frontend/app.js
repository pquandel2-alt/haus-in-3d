import { showHouse } from './viewer.js';
import { liveCards } from './live-cards.js';
import { makeDeviceDesign } from './device-panels.js';

const $ = (selector) => document.querySelector(selector);
const status = $('#status');
const selection = $('#selection');
const editor = $('#editor');
const welcome = $('#welcome');
const file = $('#file');
const domain = (entity) => entity.split('.')[0];
const numeric = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
let model, revision, viewer, selected, editing = false, drawing = false, floor = 'all';
let roomSelection = null;
const expandedRoomDevices = new Set();
const coverViews = new Map(), activeCovers = new Map(), coverBadges = new Map();
const coverMoving = state => ['opening', 'closing'].includes(state?.state);
const coverPosition = state => Number.isFinite(state?.attributes?.current_position) ? state.attributes.current_position
  : state?.state === 'closed' ? 0 : null;
function roomDevice(id) {
  const state = states.get(id);
  if (domain(id) === 'light') {
    const name = `${id} ${state?.attributes?.friendly_name ?? ''}`;
    return !/(?:display|bildschirm|speaker|satellite|satellit|alexa|amazon[ _-]echo)/i.test(name);
  }
  return domain(id) === 'cover' && !['awning', 'curtain', 'door', 'garage', 'gate', 'window']
    .includes(state?.attributes?.device_class);
}
let splitDraft = null;
let wallMode = false, pickedWall = null;
const localId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const splitNames = ['Esszimmer', 'Küche', 'Wohnzimmer'];
let roomInfo = new Map();
let states = new Map(), preview = false, stateSignature = '', saving = false;
const designs = makeDeviceDesign(node, button, runAction);
const cards = liveCards($('#live-layer'), node, (id) => { selected = id; renderSelection(); });

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

function button(text, onClick) {
  const element = node('button', text);
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}

function announce(message = '') {
  status.hidden = !message;
  status.textContent = message;
}

async function api(path, method = 'GET', body) {
  const response = await fetch(`./api/${path}`, {
    method, cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json', 'X-Haus-3D': '1' }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Anfrage fehlgeschlagen.');
  return result;
}

async function save(next) {
  if (saving) return false;
  saving = true;
  try {
    const saved = await api('model', 'PUT', { revision, model: next });
    ({ model, revision } = saved);
    updateCards();
    void refreshRooms();
    return true;
  } catch (error) {
    announce(error.message);
    return false;
  } finally { saving = false; }
}

function hasGeometry() {
  return model.objects.length || Object.values(model.levels).some(level => level.floors.length || level.boxes.length || level.windows.length);
}

function rebuildScene() {
  viewer?.dispose();
  viewer = null;
  welcome.hidden = Boolean(hasGeometry());
  updateCards();
  if (!welcome.hidden) return;
  try {
    viewer = showHouse({ viewport: $('#viewport'), model, floor,
      onSelect: selectObject, onPlace: placeObject, onWallSelect(value) { pickedWall = value; renderSelection(); }, onFrame: cards.project });
    viewer.editWalls(wallMode);
    viewer.setStates(states, roomInfo);
  } catch (error) {
    announce('Die 3D-Ansicht konnte in diesem Browser nicht gestartet werden.');
    console.error(error);
  }
}

const entityName = (id) => states.get(id)?.attributes.friendly_name ?? id;

function cardValue(field) {
  const state = states.get(field.entity);
  if (!state || ['unavailable', 'unknown'].includes(state.state)) return '–';
  if (field.attribute) {
    const value = state.attributes[field.attribute];
    if (!Number.isFinite(value)) return '–';
    return `${numeric.format(field.attribute === 'brightness' ? Math.round(value * 100 / 255) : value)}${field.attribute.includes('temperature') ? ' °C' : ' %'}`;
  }
  if (field.label === 'Müll' && state.state.includes('|')) return state.state.split('|')[1].trim();
  return translatedState(state);
}

function updateCards() {
  cards.configure(model?.status_cards ?? []);
  cards.paint(cardValue);
}

function translatedState(state) {
  if (!state) return 'Kein Live-Zustand';
  const value = state.state;
  const unit = state.attributes.unit_of_measurement;
  if (state.entity_id.startsWith('binary_sensor.') && ['door', 'window', 'opening', 'garage_door'].includes(state.attributes.device_class)) {
    if (value === 'on') return 'Offen';
    if (value === 'off') return 'Geschlossen';
  }
  const translated = { on: 'An', off: 'Aus', open: 'Offen', closed: 'Geschlossen', opening: 'Öffnet', closing: 'Schließt',
    HEATING: 'Heizen', STANDBY: 'Bereitschaft', DOMESTIC_HOT_WATER: 'Warmwasser', unavailable: 'Nicht verfügbar', unknown: 'Unbekannt' };
  if (Object.hasOwn(translated, value)) return translated[value];
  const degrees = state.attributes.current_temperature;
  if (state.entity_id.startsWith('climate.') && Number.isFinite(degrees)) return `${numeric.format(degrees)} °C`;
  return Number.isFinite(Number(value)) && unit ? `${numeric.format(Number(value))} ${unit}` : value;
}

function paintCover(entity, state, target = activeCovers.get(entity)?.target ?? null) {
  coverViews.get(entity)?.(state, target);
  const badge = coverBadges.get(entity);
  if (badge) {
    badge.textContent = translatedState(state);
    badge.dataset.active = String(coverMoving(state));
  }
}

function followCover(entity, action, value) {
  const started = Date.now();
  const target = action === 'set_cover_position' ? value : action === 'open_cover' ? 100 : action === 'close_cover' ? 0 : null;
  const previous = activeCovers.get(entity);
  clearTimeout(previous?.timer);
  const follow = { started, target, lastChange: started, latest: states.get(entity), timer: null };
  activeCovers.set(entity, follow);
  paintCover(entity, follow.latest, target);

  async function poll() {
    if (activeCovers.get(entity) !== follow) return;
    if (Date.now() - started > 55000) { finish(); return; }
    try {
      const current = await api(`cover-state?id=${encodeURIComponent(entity)}`);
      if (activeCovers.get(entity) !== follow) return;
      const before = follow.latest, pos = coverPosition(current);
      const changed = before?.state !== current.state || coverPosition(before) !== pos;
      if (changed) follow.lastChange = Date.now();
      follow.latest = current;
      states.set(entity, current);
      if (changed) {
        cards.paint(cardValue);
        viewer?.setStates(states, roomInfo);
      }
      paintCover(entity, current, target);
      const reached = target !== null && (pos !== null ? Math.abs(pos - target) <= 1
        : target === 100 && current.state === 'open');
      const elapsed = Date.now() - started;
      if (reached && !coverMoving(current) || (!coverMoving(current) && elapsed > 6500 && Date.now() - follow.lastChange > 3500)) {
        finish(); return;
      }
    } catch { /* Retry a short-lived reconnect without inventing motion. */ }
    if (activeCovers.get(entity) === follow) follow.timer = setTimeout(poll, 350);
  }

  function finish() {
    if (activeCovers.get(entity) !== follow) return;
    activeCovers.delete(entity);
    paintCover(entity, states.get(entity), null);
  }

  void poll();
}

async function runAction(control, entity, action, value) {
  const object = selected;
  control.disabled = true;
  try {
    await api('command', 'POST', { object, entity, action, value });
    announce();
    if (domain(entity) === 'cover') followCover(entity, action, value);
    else if (selected === object) await refreshStates(true);
    return true;
  } catch (error) { announce(error.message); return false; }
  finally { control.disabled = false; }
}

function deviceControl(entity) {
  const state = states.get(entity);
  const title = node('div', '', 'entity-title');
  title.append(node('strong', entityName(entity)), node('span', translatedState(state), 'state'));
  const row = node('div', '', 'entity');
  row.append(title);
  if (!state || ['unavailable', 'unknown'].includes(state.state)) return row;
  if (domain(entity) === 'cover') {
    const panel = designs.cover(entity, state);
    coverViews.set(entity, (current, target) => {
      title.querySelector('.state').textContent = translatedState(current);
      panel.updatePosition(current, target);
    });
    row.append(panel);
    paintCover(entity, state);
    return row;
  }
  if (domain(entity) === 'light') { row.append(designs.light(entity, state)); return row; }
  const actions = node('div', '', 'actions');
  const add = (label, action, value) => {
    const control = button(label, () => { void runAction(control, entity, action, value); });
    actions.append(control);
  };
  switch (domain(entity)) {
    case 'switch': case 'input_boolean': case 'fan':
      add('An', 'turn_on'); add('Aus', 'turn_off'); break;
    case 'climate': case 'water_heater': {
      if (!Number.isFinite(state.attributes.temperature)) break;
      const label = node('label', 'Solltemperatur');
      const field = document.createElement('input');
      field.type = 'number'; field.min = state.attributes.min_temp ?? 5; field.max = state.attributes.max_temp ?? 35;
      field.step = state.attributes.target_temp_step ?? .5; field.value = state.attributes.temperature;
      label.append(field);
      const apply = button('Temperatur setzen', () => {
        if (field.value && field.reportValidity()) void runAction(apply, entity, 'set_temperature', Number(field.value));
      });
      actions.append(label, apply);
      break;
    }
    case 'media_player': add('An', 'turn_on'); add('Aus', 'turn_off'); add('Play/Pause', 'media_play_pause'); break;
    case 'select': case 'input_select': {
      const label = node('label', 'Einstellung');
      const field = document.createElement('select');
      for (const option of state.attributes.options ?? []) {
        const element = node('option', option); element.value = option; field.append(element);
      }
      field.value = state.state;
      label.append(field);
      const apply = button('Übernehmen', () => { if (field.value) void runAction(apply, entity, 'select_option', field.value); });
      actions.append(label, apply);
      break;
    }
    case 'button': add('Ausführen', 'press'); break;
    case 'scene': case 'script': add('Ausführen', 'turn_on'); break;
  }
  if (actions.childElementCount) row.append(actions);
  return row;
}

function isRoom(id) {
  return Boolean(id && Object.values(model.levels).some(level =>
    level.floors.some(surface => surface.binding === id && ['floor', 'floor plain'].includes(surface.material))));
}

function selectionEntities() {
  const linked = model.bindings[selected]?.entities ?? [];
  if (!isRoom(selected)) return linked;
  if (roomSelection?.id === selected && roomSelection.entities) return roomSelection.entities.filter(roomDevice);
  if (roomInfo.has(selected)) return roomInfo.get(selected).entities.filter(roomDevice);
  return linked.filter(roomDevice);
}

function selectObject(id) {
  selected = id;
  roomSelection = isRoom(id) && !editing ? { id, pending: true } : null;
  renderSelection();
  if (!roomSelection) return;
  const request = roomSelection;
  void api(`room?id=${encodeURIComponent(id)}`).then(result => {
    if (roomSelection !== request || selected !== id) return;
    Object.assign(request, result, { pending: false });
    renderSelection();
  }).catch(() => {
    if (roomSelection !== request || selected !== id) return;
    Object.assign(request, { pending: false, error: true });
    renderSelection();
  });
}

function clipNearer(polygon, first, second) {
  const x = second[0] - first[0], z = second[1] - first[1];
  const half = (x * (second[0] + first[0]) + z * (second[1] + first[1])) / 2;
  const side = point => x * point[0] + z * point[1] - half;
  return polygon.flatMap((point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    const d = side(point), e = side(next);
    const result = d <= 0 ? [point] : [];
    if ((d < 0 && e > 0) || (d > 0 && e < 0)) {
      const t = d / (d - e);
      result.push(point.map((value, axis) => value + t * (next[axis] - value)));
    }
    return result;
  });
}

function cancelSplit() {
  if (!splitDraft) return;
  splitDraft = null;
  viewer?.place(false);
  announce();
}

async function placeSplitPoint(location) {
  const draft = splitDraft;
  if (draft.floor && draft.floor !== location.floor) return;
  draft.floor = location.floor;
  const point = [location.position[0], location.position[2]];
  if (draft.points.some(other => Math.hypot(point[0] - other[0], point[1] - other[1]) < .3)) {
    announce(`Tippe weiter weg: Mitte von ${splitNames[draft.points.length]}.`); return;
  }
  draft.points.push(point);
  if (draft.points.length < splitNames.length) {
    announce(`Tippe jetzt in die Mitte: ${splitNames[draft.points.length]}.`); return;
  }
  cancelSplit();
  const next = structuredClone(model);
  const target = next.levels[draft.floor];
  const ids = splitNames.map((name, i) => i === 2 ? draft.id : localId());
  const occupied = new Set();
  target.floors = target.floors.flatMap(surface => {
    if (surface.binding !== draft.id || !['floor', 'floor plain'].includes(surface.material)) return [surface];
    return draft.points.flatMap((point, index) => {
      const polygon = draft.points.reduce((points, other, i) => i === index ? points : clipNearer(points, point, other), surface.points);
      const area = Math.abs(polygon.reduce((total, vertex, i) => {
        const following = polygon[(i + 1) % polygon.length];
        return total + vertex[0] * following[1] - vertex[1] * following[0];
      }, 0)) / 2;
      if (polygon.length < 3 || area < .03) return [];
      occupied.add(index);
      return [{ ...surface, points: polygon, binding: ids[index], seamless: true }];
    });
  });
  if (occupied.size !== 3) { announce('Die Punkte teilen den Boden nicht in drei Flächen. Bitte erneut versuchen.'); return; }
  for (const [index, id] of ids.entries()) {
    next.bindings[id] = { name: splitNames[index], entities: index === 2 ? next.bindings[draft.id].entities : [] };
  }
  if (await save(next)) {
    editing = false;
    editor.hidden = true;
    $('#edit').setAttribute('aria-pressed', 'false');
    rebuildScene();
    selectObject(null);
    announce('Esszimmer, Küche und Wohnzimmer sind jetzt getrennt anklickbar.');
  }
}

function roomDeviceGroup(label, entities) {
  const section = node('section', '', 'room-device-group');
  section.append(node('h3', label));
  for (const entity of entities) {
    const key = `${selected}:${entity}`;
    const state = states.get(entity);
    const details = node('details', '', 'room-device');
    details.open = expandedRoomDevices.has(key);
    details.addEventListener('toggle', () => {
      if (details.open) expandedRoomDevices.add(key);
      else expandedRoomDevices.delete(key);
    });
    const summary = node('summary', '', 'room-device-summary');
    const badge = node('span', translatedState(state), 'room-device-state');
    badge.dataset.active = String(state?.state === 'on' || coverMoving(state));
    if (domain(entity) === 'cover') coverBadges.set(entity, badge);
    summary.append(node('strong', entityName(entity)), badge);
    const controls = deviceControl(entity);
    controls.querySelector('.entity-title')?.remove();
    details.append(summary, controls);
    section.append(details);
  }
  return section;
}

function renderWallEditor({ level, index }) {
  const box = model.levels[level].boxes[index];
  if (!box || !box.material.startsWith('wall')) { selection.hidden = true; return; }
  selection.hidden = false;
  selection.classList.remove('room-selection');
  const head = node('div', '', 'selection-head');
  head.append(node('h2', 'Wand bearbeiten'), button('Schließen', () => { pickedWall = null; renderSelection(); }));
  const grid = node('div', '', 'fields');
  const labels = ['Position X', 'Position Y', 'Position Z', 'Breite X', 'Höhe', 'Tiefe Z'];
  const inputs = labels.map((label, i) => {
    const field = document.createElement('input');
    const wrapper = node('label', label);
    field.type = 'number';
    field.step = 'any';
    field.required = true;
    field.min = i < 3 ? '-200' : '0.005';
    field.max = i < 3 ? '200' : '60';
    field.value = i < 3 ? box.origin[i] : box.size[i - 3];
    wrapper.append(field);
    grid.append(wrapper);
    return field;
  });
  const saveButton = button('Wand speichern', async () => {
    if (inputs.some(field => !field.reportValidity())) return;
    const updated = structuredClone(model);
    const target = updated.levels[level].boxes[index];
    target.origin = inputs.slice(0, 3).map(field => field.valueAsNumber);
    target.size = inputs.slice(3).map(field => field.valueAsNumber);
    if (await save(updated)) {
      setWallMode(false);
      rebuildScene();
      renderSelection();
      announce('Wand im Modell gespeichert.');
    }
  });
  selection.replaceChildren(head, grid, saveButton);
}

function setWallMode(value) {
  wallMode = value;
  pickedWall = null;
  $('#wall-edit').setAttribute('aria-pressed', String(value));
  viewer?.editWalls(value);
}

function renderSelection() {
  if (editing && wallMode && pickedWall) { renderWallEditor(pickedWall); return; }
  coverViews.clear();
  coverBadges.clear();
  let binding = model.bindings[selected];
  selection.hidden = !binding;
  selection.classList.toggle('room-selection', Boolean(binding && !editing && isRoom(selected)));
  if (!binding) return;
  const head = node('div', '', 'selection-head');
  head.append(node('h2', (!editing && isRoom(selected) && (roomSelection?.id === selected ? roomSelection.label : null)) || (!editing && roomInfo.get(selected)?.label) || binding.name), button('Schließen', () => selectObject(null)));
  selection.replaceChildren(head);
  if (!editing) {
    const entities = selectionEntities();
    if (isRoom(selected)) {
      for (const [prefix, label] of [['light.', 'Lichter'], ['cover.', 'Rollläden']]) {
        const devices = entities.filter(entity => entity.startsWith(prefix));
        if (devices.length) selection.append(roomDeviceGroup(label, devices));
      }
      const room = roomSelection?.id === selected ? roomSelection : null;
      const shared = room?.shared_lights ?? roomInfo.get(selected)?.shared_lights ?? [];
      if (shared.length) {
        const extras = node('section', '', 'room-device-group room-shared');
        extras.append(node('h3', 'Raumübergreifendes Licht'));
        for (const entity of shared) {
          const state = states.get(entity);
          const row = node('div', '', 'room-device-summary');
          const badge = node('span', translatedState(state), 'room-device-state');
          badge.dataset.active = String(state?.state === 'on');
          row.append(node('span', entityName(entity)), badge);
          extras.append(row);
        }
        selection.append(extras);
      }
      const message = room?.pending ? 'Raumgeräte werden geladen …'
        : room?.error ? 'Der Home-Assistant-Bereich konnte nicht geladen werden.'
        : room?.matched === false && !preview ? 'Kein eindeutig gleichnamiger Home-Assistant-Bereich gefunden.'
        : !entities.length && !shared.length ? 'Für diesen Raum sind keine Lichter oder Rollläden hinterlegt.' : '';
      if (message) selection.append(node('p', message));
    } else {
      for (const entity of entities) selection.append(deviceControl(entity));
      if (!entities.length) selection.append(node('p', 'Diesem Objekt sind noch keine Geräte zugeordnet.'));
    }
    return;
  }
  const id = selected;
  const replacement = structuredClone(model);
  binding = replacement.bindings[id];
  const validateChanges = async (rebuild = false) => {
    if (await save(replacement)) {
      if (rebuild) rebuildScene();
      renderSelection();
    }
  };
  const nameLabel = node('label', 'Objektname');
  const name = document.createElement('input');
  name.value = binding.name; name.maxLength = 120; name.required = true;
  nameLabel.append(name);
  const object = replacement.objects.find(obj => obj.id === id);
  const dimensions = object ? [
    ['Breite', object.size, 0, .08, 12], ['Höhe', object.size, 1, .08, 12],
    ['Drehung (°)', object, 'angle', -360, 360], ['Position X', object.position, 0, -200, 200],
    ['Position Y', object.position, 1, -200, 200], ['Position Z', object.position, 2, -200, 200],
  ] : [];
  const fields = node('div', '', 'fields');
  const inputs = dimensions.map(([label, target, key, min, max]) => {
    const wrap = node('label', label);
    const field = document.createElement('input');
    field.type = 'number'; field.step = 'any'; field.min = min; field.max = max; field.required = true;
    field.value = Math.round(target[key] * 100) / 100;
    wrap.append(field); fields.append(wrap);
    return [field, target, key];
  });
  const buttons = node('div', '', 'actions');
  buttons.append(button('Objekt speichern', () => {
    if (!name.reportValidity() || inputs.some(([field]) => !field.reportValidity())) return;
    binding.name = name.value;
    for (const [field, target, key] of inputs) target[key] = Number(field.value);
    void validateChanges(Boolean(object));
  }));
  if (object) buttons.append(button('Objekt entfernen', async () => {
    if (!confirm(`„${binding.name}“ aus dem Modell entfernen?`)) return;
    replacement.objects = replacement.objects.filter(obj => obj.id !== id);
    delete replacement.bindings[id];
    if (await save(replacement)) { selected = null; rebuildScene(); renderSelection(); }
  }));
  if (isRoom(id) && /^(?:Fußbodenheizung )?Wohnbereich$/i.test(binding.name.trim())) {
    buttons.append(button('Wohnbereich aufteilen', () => {
      if (splitDraft) { cancelSplit(); return; }
      if (!viewer) return;
      drawing = false;
      $('#place').textContent = 'Im Modell platzieren';
      splitDraft = { id, points: [], floor: null };
      viewer.place(true, id);
      selection.hidden = true;
      announce('Tippe zuerst in die Mitte vom Esszimmer, dann Küche und Wohnzimmer.');
    }));
  }
  selection.append(nameLabel, fields, buttons);
  for (const entity of binding.entities) {
    const item = node('div', '', 'binding');
    const custom = replacement.status_cards.find(card => card.id.startsWith('pin:') && card.anchor === id && card.fields[0]?.entity === entity);
    const actions = node('div', '', 'actions');
    actions.append(button(custom ? 'Anzeige entfernen' : 'Wert anzeigen', () => {
      if (custom) replacement.status_cards = replacement.status_cards.filter(card => card.id !== custom.id);
      else replacement.status_cards.push({ id: `pin:${localId()}`, title: entityName(entity).slice(0, 90),
        anchor: id, offset: [30, -85], style: 'room', fields: [{ entity, label: '', attribute: null }] });
      void validateChanges();
    }), button('Entfernen', () => {
      binding.entities = binding.entities.filter(item => item !== entity);
      void validateChanges();
    }));
    item.append(node('span', entityName(entity)), actions);
    selection.append(item);
  }
  const label = node('label', 'Weitere Entität');
  const input = document.createElement('input');
  input.id = 'entity-choice'; input.setAttribute('list', 'entity-options'); input.placeholder = 'Name oder Entitäts-ID';
  const choices = document.createElement('datalist');
  choices.id = 'entity-options';
  for (const [entity] of states) {
    const item = node('option', entityName(entity)); item.value = entity; choices.append(item);
  }
  label.append(input, choices);
  selection.append(label, button('Entität zuordnen', () => {
    const entity = input.value.trim();
    if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(entity) || (!preview && !states.has(entity))) {
      announce('Wähle eine Entität aus Home Assistant.'); return;
    }
    binding.entities = [...new Set([...binding.entities, entity])];
    void validateChanges();
  }));
}

async function placeObject(location) {
  if (splitDraft) { await placeSplitPoint(location); return; }
  if (!drawing) return;
  const next = structuredClone(model);
  const kind = $('#kind').value;
  const name = $('#kind').selectedOptions[0].textContent;
  const id = localId();
  const size = { window: [1.05, 1.0], door: [.9, 2.0], light: [.38, .14] }[kind];
  const position = location.position.map(value => Math.round(value * 100) / 100);
  if (kind === 'light') position[1] = Math.max(position[1], 2.35);
  else position[1] = Math.max(position[1], size[1] / 2);
  next.objects.push({ id, floor: location.floor, kind, position, angle: location.angle, size });
  next.bindings[id] = { name, entities: [] };
  if (await save(next)) {
    drawing = false;
    $('#place').textContent = 'Im Modell platzieren';
    selected = id;
    rebuildScene(); renderSelection(); announce();
  }
}

async function refreshRooms() {
  try {
    roomInfo = new Map(Object.entries(await api('rooms')));
      viewer?.setStates(states, roomInfo);
  } catch { /* Directly linked devices still work if the areas cannot be loaded. */ }
}

async function refreshStates(force = false) {
  try {
    const snapshot = new Map((await api('entities')).map(state => [state.entity_id, state]));
    for (const [id, follow] of activeCovers) if (follow.latest) snapshot.set(id, follow.latest);
    states = snapshot;
    for (const [id, state] of states) {
      if (domain(id) !== 'cover') continue;
      if (coverMoving(state) && !activeCovers.has(id)) followCover(id, null, null);
      else paintCover(id, state);
    }
    cards.paint(cardValue);
    viewer?.setStates(states, roomInfo);
    const signature = JSON.stringify([...selectionEntities(), ...(roomInfo.get(selected)?.shared_lights ?? [])].map(entity => states.get(entity)));
    if (!editing && (force || (signature !== stateSignature && !selection.contains(document.activeElement)
      && ![...coverViews.keys()].some(id => activeCovers.has(id))))) renderSelection();
    stateSignature = signature;
  } catch (error) { announce(error.message); }
}

async function init() {
  ({ model, revision, preview } = await api('model'));
  rebuildScene(); void refreshRooms(); announce(preview ? 'Lokale Vorschau · Gerätebefehle deaktiviert' : '');
  for (const tab of document.querySelectorAll('[data-floor]')) tab.addEventListener('click', () => {
    cancelSplit();
    setWallMode(false);
    floor = tab.dataset.floor;
    for (const control of document.querySelectorAll('[data-floor]')) control.setAttribute('aria-pressed', String(control === tab));
    viewer?.setFloor(floor); selectObject(null);
  });
  $('#reset').addEventListener('click', () => viewer?.fit());
  $('#show-values').addEventListener('click', (event) => {
    const visible = event.target.getAttribute('aria-pressed') !== 'true';
    event.target.setAttribute('aria-pressed', String(visible));
    cards.show(visible);
  });
  $('#edit').addEventListener('click', (event) => {
    cancelSplit();
    setWallMode(false);
    editing = !editing; editor.hidden = !editing;
    event.target.setAttribute('aria-pressed', String(editing));
    if (!editing && drawing) { drawing = false; viewer?.place(false); announce(); }
    $('#place').textContent = 'Im Modell platzieren';
    viewer?.setStates(states, roomInfo);
    selectObject(selected);
  });
  $('#wall-edit').addEventListener('click', () => {
    if (!viewer) return;
    cancelSplit();
    drawing = false;
    viewer.place(false);
    $('#place').textContent = 'Im Modell platzieren';
    setWallMode(!wallMode);
    selectObject(null);
    announce(wallMode ? 'Tippe auf ein Wandstück.' : '');
  });
  $('#place').addEventListener('click', (event) => {
    if (!viewer) { announce('Importiere zuerst ein Modell.'); return; }
    cancelSplit();
    setWallMode(false);
    drawing = !drawing; viewer.place(drawing);
    event.target.textContent = drawing ? 'Platzieren abbrechen' : 'Im Modell platzieren';
    announce(drawing ? 'Tippe im Modell auf die gewünschte Stelle.' : '');
  });
  for (const id of ['#import', '#welcome-import']) $(id).addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const upload = file.files?.[0];
    file.value = '';
    if (!upload) return;
    if (hasGeometry() && !confirm('Das gespeicherte Hausmodell durch diese Datei ersetzen?')) return;
    try {
      if (upload.size > 2_000_000) throw new Error('Die Datei darf höchstens 2 MB groß sein.');
      if (await save(JSON.parse(await upload.text()))) { selected = null; drawing = false; rebuildScene(); renderSelection(); announce(); }
    } catch (error) { announce(error.message); }
  });
  $('#export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = 'Haus-in-3D.model.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 500);
  });
  await refreshStates();
  setInterval(refreshStates, 4000);
  setInterval(() => cards.paint(cardValue), 30000);
}

init().catch(error => announce(error.message));
