import { clusters, fitView, mapPins, moveView, zoomView } from '../domain/geography.mjs';
import { calendarDate, locale, t } from '../i18n/language.mjs';
import { button, el, select } from './controls.mjs';
import { paintMap } from './map-canvas.mjs';

function control(label, symbol, act) {
  const item = button(label, act);
  item.textContent = symbol;
  item.title = label;
  return item;
}

export function mapButton(trip, day, { navigate, streets }) {
  return button(t('Geographic map'), event => {
    const opener = event.currentTarget;
    const dialog = el('dialog', null, 'geo-map');
    const title = t('Route map');
    dialog.setAttribute('aria-label', title);
    const header = el('div', null, 'map-header');
    const dismiss = button(t('Close map'), () => close());
    header.append(el('h2', title), dismiss);
    const filter = select(t('Map day'), 'mapDay', [
      ['', t('All days')],
      ...trip.days.map(row => [row.dayId, t('Day {0}', row.offset + 1) + (row.date ? ' · ' + calendarDate(row.date) : '')]),
    ], day.dayId);
    const choice = filter.querySelector('select');
    choice.setAttribute('aria-label', t('Map day'));
    const tools = el('div', null, 'map-tools');
    const zoomOut = control(t('Zoom out'), '−', () => zoom(-1));
    const zoomIn = control(t('Zoom in'), '+', () => zoom(1));
    const fit = button(t('Fit route'), reset);
    tools.append(filter, zoomOut, zoomIn, fit);
    const background = el('div', null, 'map-background');
    const frame = el('div', null, 'map-frame');
    const center = el('small', null, 'map-center');
    const canvas = el('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', t('Use arrow keys to pan and plus or minus to zoom.'));
    const markers = el('div', null, 'map-markers');
    frame.append(canvas, markers);
    background.append(frame, center, el('small', t('Land outlines · Natural Earth')));
    const summary = el('p', null, 'map-status');
    summary.role = 'status';
    const selected = el('div', null, 'map-picked');
    const directory = el('details', null, 'map-directory');
    const provider = el('div');
    const schematic = button(t('Schematic map'), () => {
      const target = trip.days.find(row => row.dayId === choice.value) ?? day;
      close();
      navigate(target.offset);
    });
    const links = el('div', null, 'map-links');
    links.append(schematic, el('small', t('Dashed lines show visit order. Add coordinates in Stop details.')));
    dialog.append(header, tools, summary, background, selected, directory, links, provider);
    document.body.append(dialog);
    dialog.showModal();

    let view, pins, groups, drag, stopped = false;
    const picked = new Set();
    const markerGroups = new WeakMap();
    const canDraw = typeof Path2D === 'function' && canvas.getContext('2d') !== null;
    const degrees = new Intl.NumberFormat(locale(), { minimumFractionDigits: 4, maximumFractionDigits: 4 });
    const street = canDraw ? streets?.(provider, background, () => draw(false)) : null;
    const resize = new ResizeObserver(() => {
      if (!view || stopped) return;
      const width = frame.clientWidth, height = frame.clientHeight;
      if (!width || !height || (width === view.width && height === view.height)) return;
      // Scrollbars, tools and rotation can resize the canvas while a
      // visit link has focus. Keep its node and the user's current view.
      view = { ...view, width, height };
      draw();
    });
    resize.observe(frame);
    const observe = new MutationObserver(() => {
      if (!opener.isConnected || opener.closest('[hidden]')) close();
    });
    observe.observe(document.querySelector('#workspace'), { childList: true, attributes: true });

    function close() {
      if (stopped) return;
      stopped = true;
      resize.disconnect();
      observe.disconnect();
      street?.close();
      dialog.close();
      dialog.remove();
      if (opener.isConnected) opener.focus({ preventScroll: true });
    }

    function item(pin) {
      const row = el('div');
      const label = t('{0}. {1} · Day {2}', pin.number, pin.name, pin.day);
      const jump = button(t('Show in itinerary · {0}', label), () => {
        close();
        navigate(pin.day - 1, pin.visitId);
      });
      jump.textContent = label + ' ↗';
      jump.className = 'quiet';
      row.append(jump);
      if (!pin.point) row.append(el('small', t('No map pin')));
      return row;
    }

    function choose(group, marker) {
      picked.clear();
      for (const pin of group.pins) picked.add(pin.visitId);
      for (const node of markers.children) node.setAttribute('aria-pressed', String(marker === node));
      selected.hidden = false;
      selected.replaceChildren(el('strong', t('Show in itinerary')), ...group.pins.map(item));
      selected.querySelector('button').focus();
    }

    function draw(viewChanged = true) {
      if (stopped || !view) return;
      // A tile repaint during a stationary pointer hold is not a pan.
      if (viewChanged) groups = clusters(pins, view);
      paintMap(canvas, view, pins, street, viewChanged && Boolean(drag), groups);
      if (!viewChanged) return;
      const missing = pins.filter(pin => !pin.point).length;
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * view.y))) * 180 / Math.PI;
      const lon = view.x * 360 - 180;
      center.textContent = t('Center · {0}° / {1}°', degrees.format(lat), degrees.format(lon));
      summary.textContent = t('Zoom {0} · {1} mapped · {2} without pins', view.zoom, pins.length - missing, missing);
      // Keep arrow-key navigation available when the focused zoom
      // button reaches its limit and leaves the tab order.
      if ((view.zoom === 0 && document.activeElement === zoomOut)
          || (view.zoom === 18 && document.activeElement === zoomIn)) canvas.focus();
      zoomOut.disabled = view.zoom === 0;
      zoomIn.disabled = view.zoom === 18;
      // Screen-space clusters can split or merge as the map moves.
      // Selection and keyboard focus follow the original visits.
      const focus = markerGroups.get(document.activeElement);
      const focusedIds = focus && new Set(focus.pins.map(pin => pin.visitId));
      let focusTarget;
      markers.replaceChildren();
      for (const group of groups) {
        const [pin] = group.pins;
        const multiple = group.pins.length > 1;
        const label = multiple ? t('{0} stops near marker {1}', group.pins.length, pin.number)
          : t('Stop {0} · {1}', pin.number, pin.name);
        const marker = control(label, multiple ? '×' + group.pins.length : String(pin.number), () => choose(group, marker));
        marker.className = multiple ? 'map-marker cluster' : 'map-marker';
        marker.style.left = group.x + 'px';
        marker.style.top = group.y + 'px';
        marker.setAttribute('aria-pressed', String(group.pins.some(pin => picked.has(pin.visitId))));
        markerGroups.set(marker, group);
        if (focusedIds && !focusTarget && group.pins.some(pin => focusedIds.has(pin.visitId))) focusTarget = marker;
        markers.append(marker);
      }
      if (focusedIds) (focusTarget ?? canvas).focus({ preventScroll: true });
    }

    function reset() {
      drag = null;
      background.hidden = false;
      view = canDraw && fitView(pins, frame.clientWidth, frame.clientHeight);
      if (!view && ([zoomOut, zoomIn, fit].includes(document.activeElement)
          || background.contains(document.activeElement))) choice.focus();
      zoomOut.disabled = zoomIn.disabled = fit.disabled = !view;
      background.hidden = !view;
      if (!view) {
        markers.replaceChildren();
        street?.paint(null, null, false);
        summary.textContent = !canDraw ? t('Map drawing unavailable. Choose a stop or open the schematic.') : pins.length
          ? t('No saved locations can be mapped. Check for missing coordinates or polar locations.')
          : t('No upcoming activities on this day.');
      } else draw();
    }

    function showDay() {
      picked.clear();
      selected.hidden = true;
      selected.replaceChildren();
      pins = mapPins(trip, choice.value);
      directory.replaceChildren(el('summary', t('All stops ({0})', pins.length)), ...pins.map(item));
      directory.open = !canDraw || !pins.some(pin => pin.point);
      directory.hidden = !pins.length;
      reset();
    }

    function zoom(change) {
      if (!view) return;
      view = zoomView(view, change);
      draw();
    }
    choice.onchange = showDay;
    dialog.oncancel = event => { event.preventDefault(); close(); };
    canvas.onkeydown = event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const arrows = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] };
      if (Object.hasOwn(arrows, event.key)) {
        view = moveView(view, ...arrows[event.key]);
        draw();
      } else if (['+', '='].includes(event.key)) zoom(1);
      else if (event.key === '-') zoom(-1);
      else return;
      event.preventDefault();
    };
    canvas.onpointerdown = event => {
      if (event.button || drag) return;
      canvas.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    canvas.onpointermove = event => {
      if (drag?.id !== event.pointerId) return;
      // Apply only the pointer delta. The keyboard, zoom controls or
      // resize observer may have changed the view during this gesture.
      view = moveView(view, drag.x - event.clientX, drag.y - event.clientY);
      drag.x = event.clientX;
      drag.y = event.clientY;
      draw();
    };
    canvas.onlostpointercapture = event => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      draw();
    };
    showDay();
  }, 'quiet');
}
