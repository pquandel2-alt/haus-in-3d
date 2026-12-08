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
let roomInfo = new Map();
let states = new Map(), preview = false, stateSignature = '', saving = false;
const designs = makeDeviceDesign(node, button, runAction);
const roomPins = new Map();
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

function buildRoomPins() {
  roomPins.clear();
  const layer = $('#room-layer');
  layer.replaceChildren();
  for (const level of Object.values(model.levels)) {
    for (const surface of level.floors) {
      const id = surface.binding;
      if (!id || !model.bindings[id] || !['floor', 'floor plain'].includes(surface.material) || roomPins.has(id)) continue;
      const pin = button('⌂', () => selectObject(id));
      pin.className = 'room-pin';
      pin.hidden = true;
      roomPins.set(id, pin);
      layer.append(pin);
    }
  }
  updateRoomPins();
}

function updateRoomPins() {
  for (const [id, pin] of roomPins) {
    const room = roomInfo.get(id);
    const label = room?.label || model.bindings[id].name;
    pin.setAttribute('aria-label', `Raum öffnen: ${label}`);
    pin.setAttribute('aria-pressed', String(selected === id));
    pin.title = label;
    const entities = room?.entities ?? model.bindings[id].entities;
    pin.dataset.lit = String(entities.some(entity => entity.startsWith('light.') && states.get(entity)?.state === 'on'));
  }
}

function projectRoomPins(project) {
  for (const [id, pin] of roomPins) {
    const point = !editing && project(id, .42);
    pin.hidden = !point;
    if (point) {
      pin.style.left = `${point.x}px`;
      pin.style.top = `${point.y}px`;
    }
  }
}

function rebuildScene() {
  viewer?.dispose();
  viewer = null;
  welcome.hidden = Boolean(hasGeometry());
  updateCards();
  buildRoomPins();
  if (!welcome.hidden) return;
  try {
    viewer = showHouse({ viewport: $('#viewport'), model, floor,
      onSelect: selectObject, onPlace: placeObject, onFrame(project) { cards.project(project); projectRoomPins(project); } });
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

async function runAction(control, entity, action, value) {
  const object = selected;
  control.disabled = true;
  try {
    await api('command', 'POST', { object, entity, action, value });
    announce();
    if (selected === object) await refreshStates(true);
  } catch (error) { announce(error.message); }
  finally { control.disabled = false; }
}

function deviceControl(entity) {
  const state = states.get(entity);
  const title = node('div', '', 'entity-title');
  title.append(node('strong', entityName(entity)), node('span', translatedState(state), 'state'));
  const row = node('div', '', 'entity');
  row.append(title);
  if (!state || ['unavailable', 'unknown'].includes(state.state)) return row;
  if (domain(entity) === 'cover') { row.append(designs.cover(entity, state)); return row; }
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
  if (roomSelection?.id === selected && roomSelection.entities) return roomSelection.entities;
  if (roomInfo.has(selected)) return roomInfo.get(selected).entities;
  return linked.filter(entity => ['light', 'switch', 'fan', 'media_player', 'input_boolean'].includes(domain(entity)));
}

function selectObject(id) {
  selected = id;
  updateRoomPins();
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

function renderSelection() {
  let binding = model.bindings[selected];
  selection.hidden = !binding;
  if (!binding) return;
  const head = node('div', '', 'selection-head');
  head.append(node('h2', (!editing && isRoom(selected) && (roomSelection?.id === selected ? roomSelection.label : null)) || (!editing && roomInfo.get(selected)?.label) || binding.name), button('Schließen', () => selectObject(null)));
  selection.replaceChildren(head);
  if (!editing) {
    const entities = selectionEntities();
    for (const entity of entities) selection.append(deviceControl(entity));
    if (isRoom(selected)) {
      const room = roomSelection?.id === selected ? roomSelection : null;
      const message = room?.pending ? 'Raumgeräte werden geladen …'
        : room?.error ? 'Der Home-Assistant-Bereich konnte nicht geladen werden.'
        : room?.matched === false && !preview ? 'Kein eindeutig gleichnamiger Home-Assistant-Bereich gefunden.'
        : !entities.length ? 'Für diesen Raum sind keine schaltbaren Geräte hinterlegt.' : '';
      if (message) selection.append(node('p', message));
    } else if (!entities.length) selection.append(node('p', 'Diesem Objekt sind noch keine Geräte zugeordnet.'));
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
  selection.append(nameLabel, fields, buttons);
  for (const entity of binding.entities) {
    const item = node('div', '', 'binding');
    const custom = replacement.status_cards.find(card => card.id.startsWith('pin:') && card.anchor === id && card.fields[0]?.entity === entity);
    const actions = node('div', '', 'actions');
    actions.append(button(custom ? 'Anzeige entfernen' : 'Wert anzeigen', () => {
      if (custom) replacement.status_cards = replacement.status_cards.filter(card => card.id !== custom.id);
      else replacement.status_cards.push({ id: `pin:${crypto.randomUUID()}`, title: entityName(entity).slice(0, 90),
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
  if (!drawing) return;
  const next = structuredClone(model);
  const kind = $('#kind').value;
  const name = $('#kind').selectedOptions[0].textContent;
  const id = crypto.randomUUID();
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
    updateRoomPins();
    viewer?.setStates(states, roomInfo);
  } catch { /* Directly linked devices still work if the areas cannot be loaded. */ }
}

async function refreshStates(force = false) {
  try {
    states = new Map((await api('entities')).map(state => [state.entity_id, state]));
    cards.paint(cardValue);
    viewer?.setStates(states, roomInfo);
    const signature = JSON.stringify(selectionEntities().map(entity => states.get(entity)));
    if (!editing && (force || (signature !== stateSignature && !selection.contains(document.activeElement)))) renderSelection();
    stateSignature = signature;
  } catch (error) { announce(error.message); }
}

async function init() {
  ({ model, revision, preview } = await api('model'));
  rebuildScene(); void refreshRooms(); announce(preview ? 'Lokale Vorschau · Gerätebefehle deaktiviert' : '');
  for (const tab of document.querySelectorAll('[data-floor]')) tab.addEventListener('click', () => {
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
    editing = !editing; editor.hidden = !editing;
    event.target.setAttribute('aria-pressed', String(editing));
    if (!editing && drawing) { drawing = false; viewer?.place(false); announce(); }
    $('#place').textContent = 'Im Modell platzieren';
    viewer?.setStates(states, roomInfo);
    selectObject(selected);
  });
  $('#place').addEventListener('click', (event) => {
    if (!viewer) { announce('Importiere zuerst ein Modell.'); return; }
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
  setInterval(refreshStates, 8000);
  setInterval(() => cards.paint(cardValue), 30000);
}

init().catch(error => announce(error.message));
