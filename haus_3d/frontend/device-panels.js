const finitePosition = value => Number.isFinite(value) && value >= 0 && value <= 100;

export function makeDeviceDesign(node, button, runAction) {
  function action(label, service, entity, value = null, className = '') {
    const btn = button(label, () => { void runAction(btn, entity, service, typeof value === 'function' ? value() : value); });
    btn.className = className;
    return btn;
  }

  function rangePanel({ initial, label, min = 0, render, actions }) {
    const group = node('div', '', 'range-panel');
    const header = node('div', '', 'range-header');
    const caption = node('label', label);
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
    caption.append(slider);
    header.append(node('span', label), meter);
    group.append(header, caption, actions(() => Number(slider.value), (value) => {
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
    art.setAttribute('aria-hidden', 'true');
    art.append(node('div', '', 'shutter-window'), node('div', '', 'shutter-slats'));
    const hero = node('div', '', 'shutter-hero');
    const readout = node('div', '', 'shutter-readout');
    const moving = { opening: 'Öffnet', closing: 'Schließt' };
    readout.append(node('span', moving[state.state] ?? 'Aktuelle Öffnung'),
      node('strong', current === null ? '–' : `${current} %`));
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
      panel.append(rangePanel({ initial: current ?? 50, label: 'Zielöffnung', render: show,
        actions(value, set) {
          const row = node('div', '', 'target-actions');
          const presets = node('div', '', 'presets');
          for (const amount of [25, 50, 75]) presets.append(button(`${amount} %`, () => set(amount)));
          row.append(presets, action('Position fahren', 'set_cover_position', entity, value, 'primary-action'));
          return row;
        },
      }));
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
