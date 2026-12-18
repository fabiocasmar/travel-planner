import { screenPoint, worldSize } from '../domain/geography.mjs';
import { land } from '../domain/land.mjs';
import { locale } from '../i18n/language.mjs';

let continents;

// Draw the bundled Natural Earth land polygons at the same scale as
// street tiles. Graticules and a scale bar keep the local view usable at
// city scale, where this generalized coastline may be outside the map.
function localLayer(ctx, view) {
  const size = worldSize(view);
  const x = view.width / 2 - view.x * size;
  const y = view.height / 2 - view.y * size;
  ctx.fillStyle = '#cde4eb';
  ctx.fillRect(0, 0, view.width, view.height);
  continents ??= new Path2D(land.join(''));
  ctx.fillStyle = '#f3efd8';
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 65535, size / 65535);
  for (let offset = Math.floor(-x / size); offset < Math.ceil((view.width - x) / size); offset++) {
    ctx.save();
    ctx.translate(offset * 65535, 0);
    ctx.fill(continents, 'evenodd');
    ctx.restore();
  }
  ctx.restore();
  const divisions = Math.max(2, Math.round(size / 105));
  const step = size / divisions;
  ctx.beginPath();
  for (let i = x % step; i < view.width; i += step) {
    ctx.moveTo(i, 0);
    ctx.lineTo(i, view.height);
  }
  for (let j = y % step; j < view.height; j += step) {
    ctx.moveTo(0, j);
    ctx.lineTo(view.width, j);
  }
  ctx.strokeStyle = '#617f802e';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function regionalLocator(ctx, view, markers) {
  if (view.zoom < 4) return;
  // A small regional locator keeps a close-up inland view recognizable.
  const width = Math.min(126, view.width * .35), height = width * .65;
  // Leave the scale bar and the full 44 px touch targets plus their
  // focus outlines clear. On a crowded map the stops take priority.
  const right = view.width - width - 8, bottom = view.height - height - 8;
  const position = [[right, 8], [right, bottom], [8, bottom], [8, 42]].find(([left, top]) =>
    markers.every(({ x, y }) => x + 26 < left || x - 26 > left + width || y + 26 < top || y - 26 > top + height));
  if (!position) return;
  const locator = width * 2;
  const west = width / 2 - locator * view.x;
  ctx.save();
  ctx.translate(...position);
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = '#83b7c9';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#fffaf0';
  ctx.save();
  ctx.translate(west, height / 2 - locator * view.y);
  ctx.scale(locator / 65535, locator / 65535);
  for (const offset of [-1, 0, 1]) {
    ctx.save();
    ctx.translate(offset * 65535, 0);
    ctx.fill(continents, 'evenodd');
    ctx.restore();
  }
  ctx.restore();
  ctx.strokeStyle = 'white';
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, width, height);
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, 4, 0, 2 * Math.PI);
  ctx.fillStyle = '#a34314';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function scaleBar(ctx, view) {
  const metersPerPixel = 40075016.69 / worldSize(view) / Math.cosh((1 - 2 * view.y) * Math.PI);
  const maximum = Math.min(100, view.width / 3) * metersPerPixel;
  const unit = 10 ** Math.floor(Math.log10(maximum));
  const meters = unit * [5, 2, 1].find(value => value * unit <= maximum);
  const length = meters / metersPerPixel;
  const number = new Intl.NumberFormat(locale()).format(meters >= 1000 ? meters / 1000 : meters);
  const label = number + (meters >= 1000 ? ' km' : ' m');
  ctx.font = '600 12px system-ui';
  ctx.fillStyle = '#fffffff2';
  ctx.fillRect(6, 6, Math.max(length, ctx.measureText(label).width) + 12, 28);
  ctx.fillStyle = '#153d38';
  ctx.fillText(label, 12, 22);
  ctx.fillRect(12, 27, length, 2);
}

export function drawVisitTrace(ctx, pins, view) {
  const world = worldSize(view);
  const segments = [];
  // Clip before dashing. At high zoom an off-screen leg can be millions
  // of pixels long. Include the full width of the white outline at edges.
  function add(x, y, toX, toY) {
    const dx = toX - x, dy = toY - y;
    if (!dx && !dy) return;
    let start = 0, end = 1;
    for (const [from, delta, size] of [[x, dx, view.width], [y, dy, view.height]]) {
      if (delta === 0) {
        if (from < -4 || from > size + 4) return;
        continue;
      }
      const a = (-4 - from) / delta, b = (size + 4 - from) / delta;
      start = Math.max(start, Math.min(a, b));
      end = Math.min(end, Math.max(a, b));
      if (start >= end) return;
    }
    segments.push({
      x: x + start * dx, y: y + start * dy,
      toX: x + end * dx, toY: y + end * dy,
      offset: (start * Math.hypot(dx, dy)) % 13,
    });
  }
  let previous;
  for (const pin of pins) {
    // A gap or a day change breaks the trace. Never invent a transfer.
    if (!pin.point) {
      previous = null;
      continue;
    }
    const at = screenPoint(pin.point, view);
    if (previous && previous.day === pin.day) {
      const shift = Math.round((previous.x - at.x) / world) * world;
      add(previous.x, previous.y, at.x + shift, at.y);
      if (shift) add(previous.x - shift, previous.y, at.x, at.y);
    }
    previous = { ...at, day: pin.day };
  }
  if (!segments.length) return;
  function draw(line) {
    ctx.moveTo(line.x, line.y);
    ctx.lineTo(line.toX, line.toY);
  }
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const line of segments) draw(line);
  ctx.strokeStyle = '#ffffffdd';
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = '#137465';
  ctx.lineWidth = 3.5;
  ctx.setLineDash([8, 5]);
  for (const line of segments) {
    // Retain the phase from the original point when the viewport moves.
    ctx.lineDashOffset = line.offset;
    ctx.beginPath();
    draw(line);
    ctx.stroke();
  }
  ctx.restore();
}

export function paintMap(canvas, view, pins, street, dragging, markers) {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(view.width * ratio);
  canvas.height = Math.round(view.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  localLayer(ctx, view);
  street?.paint(ctx, view, dragging);
  drawVisitTrace(ctx, pins, view);
  regionalLocator(ctx, view, markers);
  scaleBar(ctx, view);
}
