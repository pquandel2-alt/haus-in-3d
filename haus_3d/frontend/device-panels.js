const finitePosition = value => Number.isFinite(value) && value >= 0 && value <= 100;
const clampPosition = value => Math.round(Math.min(100, Math.max(0, value)));
const openingAfterDrag = (initial, deltaY, height) => clampPosition(initial - 100 * deltaY / Math.max(1, height));

export function makeDeviceDesign(node, button, runAction) {
  function action(label, service, entity, value = null, className = '') {
    const btn = button(label, () => { void runAction(btn, entity, service, typeof value === 'function' ? value() : value); });
    btn.className = className;
    return btn;
  }

  function rangePanel({ initial, label, min = 0, render, actions }) {
    const group = node('div', '', 'range-panel');
    const header = node('div', '', 'range-header');
    const meter = node('strong', `${initial} %`);
    const slider = document.createElement('input');
    slider.type = 'range'; slider.min = String(min); slider.max = '100'; slider.value = String(initial);
    slider.setAttribute('aria-label', label);
    const applyValue = () => {
      const value = Number(slider.value);
      meter.textContent = `${value} %`;
      group.style.setProperty('--range-value', `${value}%`);
      render?.(value);
    };
    slider.addEventListener('input', applyValue);
    header.append(node('span', label), meter);
    group.append(header, slider, actions(() => Number(slider.value), (value) => {
      slider.value = String(value); applyValue();
    }));
    applyValue();
    return group;
  }

  function cover(entity, state) {
    const attrs = state.attributes;
    const features = attrs.supported_features ?? 3;
    const hasPosition = finitePosition(attrs.current_position);
    const current = hasPosition ? Math.round(attrs.current_position)
      : state.state === 'closed' ? 0 : state.state === 'open' ? 100 : null;
    const art = node('div', '', 'shutter-art');
    const glass = node('div', '', 'shutter-window');
    const slats = node('div', '', 'shutter-slats');
    glass.setAttribute('aria-hidden', 'true');
    slats.setAttribute('aria-hidden', 'true');
    art.append(glass, slats);
    const hero = node('div', '', 'shutter-hero');
    const readout = node('div', '', 'shutter-readout');
    const moving = { opening: 'Öffnet', closing: 'Schließt' };
    const caption = node('span', moving[state.state] ?? 'Aktuelle Öffnung');
    const percent = node('strong', current === null ? '–' : `${current} %`);
    readout.append(caption, percent);
    hero.append(art, readout);
    const panel = node('div', '', 'cover-panel');
    const show = value => art.style.setProperty('--cover-opening', `${value}%`);
    show(current ?? 100);
    const controls = node('div', '', 'cover-controls');
    if (features & 1) controls.append(action('↑ Öffnen', 'open_cover', entity, null, 'action-panel'));
    if (features & 8) controls.append(action('Stopp', 'stop_cover', entity, null, 'action-panel'));
    if (features & 2) controls.append(action('↓ Schließen', 'close_cover', entity, null, 'action-panel'));
    panel.append(hero, controls);
    if (features & 4) {
      let draft = current ?? 50, gesture = null, busy = false;
      const grip = node('span', '', 'shutter-grip');
      grip.setAttribute('aria-hidden', 'true');
      art.append(grip);
      art.classList.add('shutter-draggable');
      art.tabIndex = 0;
      art.setAttribute('role', 'slider');
      art.setAttribute('aria-label', 'Rollladenöffnung');
      art.setAttribute('aria-orientation', 'vertical');
      art.setAttribute('aria-valuemin', '0');
      art.setAttribute('aria-valuemax', '100');
      readout.append(node('small', 'Zum Öffnen oder Schließen die Grafik hoch- oder runterziehen.', 'shutter-hint'));

      function display(value, pending = false) {
        draft = value ?? 50;
        show(value ?? 100);
        percent.textContent = value === null ? '–' : `${value} %`;
        caption.textContent = pending ? 'Zielöffnung' : moving[state.state] ?? 'Aktuelle Öffnung';
        art.setAttribute('aria-valuenow', String(draft));
        art.setAttribute('aria-valuetext', value === null ? 'Position unbekannt' : `${value} Prozent offen`);
      }

      function commit(value) {
        if (busy) return;
        if (value === current) { display(current); return; }
        busy = true;
        art.setAttribute('aria-disabled', 'true');
        display(value, true);
        void runAction(art, entity, 'set_cover_position', value).finally(() => {
          busy = false;
          art.removeAttribute('aria-disabled');
          if (art.isConnected) display(current);
        });
      }

      function clearGesture() {
        gesture = null;
        art.classList.remove('dragging');
      }
      function cancelPointer(event) {
        if (gesture?.id !== event.pointerId) return;
        clearGesture();
        display(current);
      }

      art.addEventListener('pointerdown', event => {
        if (busy || gesture || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        art.focus({ preventScroll: true });
        gesture = { id: event.pointerId, y: event.clientY, height: art.getBoundingClientRect().height, initial: current ?? 50 };
        art.setPointerCapture(event.pointerId);
        art.classList.add('dragging');
      });
      art.addEventListener('pointermove', event => {
        if (gesture?.id !== event.pointerId) return;
        const delta = event.clientY - gesture.y;
        if (Math.abs(delta) >= 4) gesture.moved = true;
        if (gesture.moved) display(openingAfterDrag(gesture.initial, delta, gesture.height), true);
      });
      art.addEventListener('pointerup', event => {
        if (gesture?.id !== event.pointerId) return;
        const delta = event.clientY - gesture.y;
        const value = openingAfterDrag(gesture.initial, delta, gesture.height);
        const moved = gesture.moved || Math.abs(delta) >= 4;
        clearGesture();
        if (moved) commit(value);
        else display(current);
      });
      art.addEventListener('pointercancel', cancelPointer);
      art.addEventListener('lostpointercapture', cancelPointer);
      art.addEventListener('keydown', event => {
        if (busy || gesture) return;
        const next = { ArrowUp: draft + 5, ArrowDown: draft - 5, Home: 0, End: 100 }[event.key];
        if (Number.isFinite(next)) {
          event.preventDefault();
          display(clampPosition(next), true);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          commit(draft);
        } else if (event.key === 'Escape') {
          display(current);
        }
      });
      display(current);
    } else {
      art.setAttribute('aria-hidden', 'true');
    }
    return panel;
  }

  function light(entity, state) {
    const panel = node('div', '', 'light-panel');
    const controls = node('div', '', 'cover-controls');
    controls.append(action('Einschalten', 'turn_on', entity, null, 'action-panel'), action('Ausschalten', 'turn_off', entity, null, 'action-panel'));
    panel.append(controls);
    const modes = state.attributes.supported_color_modes ?? [];
    if (modes.some(mode => !['onoff', 'unknown'].includes(mode))) {
      const initial = Math.max(1, Math.round((state.attributes.brightness ?? 255) * 100 / 255));
      panel.append(rangePanel({ initial, label: 'Helligkeit', min: 1,
        actions: (value) => action('Helligkeit übernehmen', 'turn_on', entity, value, 'primary-action'),
      }));
    }
    return panel;
  }

  return { cover, light };
}
