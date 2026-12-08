const clockFormat = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });

export function liveCards(layer, makeNode, onSelect) {
  let items = [];
  let projectAnchor;
  let shown = !layer.hidden;

  function layout() {
    if (!shown) return;
    const visible = [];
    const compact = layer.clientWidth < 680;
    for (const { card, element, line } of items) {
      if (card.style === 'strip') { element.hidden = false; continue; }
      const anchor = card.anchor && projectAnchor?.(card.anchor);
      element.hidden = !anchor;
      line.hidden = true;
      if (!anchor) continue;
      const size = element.getBoundingClientRect();
      const dx = card.offset[0] * (compact ? .52 : 1);
      const dy = card.offset[1] * (compact ? .56 : 1);
      const x = Math.max(size.width / 2 + 5, Math.min(layer.clientWidth - size.width / 2 - 5, anchor.x + dx));
      const y = Math.max(size.height / 2 + (compact ? 45 : 55), Math.min(layer.clientHeight - size.height / 2 - 7, anchor.y + dy));
      const overlaps = visible.some(box => Math.abs(x - box.x) < (size.width + box.width) / 2 + 3
        && Math.abs(y - box.y) < (size.height + box.height) / 2 + 3);
      if (overlaps) { element.hidden = true; continue; }
      visible.push({ x, y, width: size.width, height: size.height });
      Object.assign(element.style, { left: `${x}px`, top: `${y}px` });
      line.hidden = compact;
      Object.assign(line.style, {
        left: `${anchor.x}px`, top: `${anchor.y}px`, width: `${Math.hypot(anchor.x - x, anchor.y - y)}px`,
        transform: `rotate(${Math.atan2(y - anchor.y, x - anchor.x)}rad)`,
      });
    }
  }

  return {
    configure(cards) {
      items = cards.map(card => {
        const element = makeNode(card.anchor ? 'button' : 'section', '', `live-card ${card.style}`);
        if (card.anchor) {
          element.type = 'button'; element.addEventListener('click', () => onSelect(card.anchor));
        }
        const line = makeNode('span', '', 'live-guide');
        line.hidden = true;
        const clock = makeNode('strong', '', 'live-clock');
        const date = makeNode('span', '', 'live-date');
        if (card.style === 'strip') element.append(clock, date);
        else element.append(makeNode('span', card.title, 'live-title'));
        const fields = card.fields.map((field, index) => {
          const wrap = makeNode('span', '', index === 0 && card.style === 'room' ? 'live-primary' : 'live-reading');
          const label = makeNode('span', field.label, 'live-label');
          const text = makeNode('strong', '–');
          if (field.label) wrap.append(label);
          wrap.append(text); element.append(wrap);
          return { field, text };
        });
        return { card, element, line, clock, date, fields };
      });
      layer.replaceChildren(...items.flatMap(item => [item.line, item.element]));
      layout();
    },
    paint(labelValue) {
      const now = new Date();
      for (const { card, clock, date, fields } of items) {
        if (card.style === 'strip') {
          clock.textContent = clockFormat.format(now);
          date.textContent = dateFormat.format(now);
        }
        for (const { field, text } of fields) text.textContent = labelValue(field);
      }
      layout();
    },
    project(project) { projectAnchor = project; layout(); },
    show(value) { shown = value; layer.hidden = !shown; layout(); },
  };
}
