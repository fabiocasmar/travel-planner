import { upcomingVisits } from './visits.mjs';

// Normalized Web Mercator coordinates. Points beyond the square map are
// listed without pins, so a polar stop never lands at a different latitude.
export const latitudeLimit = Math.atan(Math.sinh(Math.PI)) * 180 / Math.PI;
const wrap = value => value - Math.floor(value);
const clamp = (value, limit) => Math.max(0, Math.min(limit, value));

export function projectPoint(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)
      || Math.abs(lat) > latitudeLimit || Math.abs(lon) > 180) return null;
  return { x: wrap((lon + 180) / 360), y: clamp((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2, 1) };
}

export function mapPins(trip, filter) {
  const stops = new Map((trip.routeData?.stops ?? []).map(row => [row.visitId, row]));
  const pins = [];
  for (const { dayId, offset, visits } of trip.days) {
    if (filter !== '' && filter !== dayId) continue;
    for (const [index, visit] of upcomingVisits(trip, { visits }).entries()) {
      const stop = stops.get(visit.visitId);
      pins.push({ visitId: visit.visitId, name: visit.name, dayId, day: offset + 1, position: index + 1,
        number: pins.length + 1, point: projectPoint(stop?.latitude, stop?.longitude) });
    }
  }
  return pins;
}

// Center the smallest containing arc by excluding the largest empty gap.
// The date line can fall inside the viewport like any other meridian.
export function fitView(pins, width, height) {
  const values = pins.map(pin => pin.point).filter(Boolean).sort((a, b) => a.x - b.x);
  if (!values.length) return null;
  let gap = 0, left = 0, top = 1, bottom = 0;
  for (const [i, point] of values.entries()) {
    const following = i + 1 === values.length ? values[0].x + 1 : values[i + 1].x;
    if (following - point.x > gap) {
      gap = following - point.x;
      left = following;
    }
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  const span = 1 - gap;
  const fit = Math.min((width - 68) / Math.max(1e-9, span), (height - 68) / Math.max(1e-9, bottom - top));
  const zoom = clamp(Math.floor(Math.log2(Math.max(1, fit) / 256)), 15);
  return { x: wrap(left + span / 2), y: (top + bottom) / 2, zoom, width, height };
}

export function worldSize({ zoom, width, height }) {
  return zoom ? 256 * 2 ** zoom : Math.max(64, Math.min(width - 56, height - 56, 256));
}

export function screenPoint(point, view) {
  const dx = point.x - view.x;
  const size = worldSize(view);
  return { x: view.width / 2 + (dx - Math.round(dx)) * size, y: view.height / 2 + (point.y - view.y) * size };
}

export function moveView(view, dx, dy) {
  const size = worldSize(view);
  return { ...view, x: wrap(view.x + dx / size), y: clamp(view.y + dy / size, 1) };
}

export function zoomView(view, steps) {
  return { ...view, zoom: clamp(view.zoom + steps, 18) };
}

// Index screen positions in touch-sized cells. A marker can overlap a
// neighbor across a cell boundary, so also check the eight adjacent cells.
export function clusters(pins, view) {
  const cells = new Map();
  const gap = 48;
  for (const pin of pins) {
    if (!pin.point) continue;
    const { x, y } = screenPoint(pin.point, view);
    if (x < 0 || x > view.width || y < 0 || y > view.height) continue;
    const cx = Math.floor(x / gap), cy = Math.floor(y / gap);
    let group;
    for (let i = cx - 1; i <= cx + 1 && !group; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        const other = cells.get(i + ',' + j);
        if (other && Math.abs(x - other.x) < gap && Math.abs(y - other.y) < gap) {
          group = other;
          break;
        }
      }
    }
    if (!group) {
      group = { x, y, pins: [] };
      cells.set(cx + ',' + cy, group);
    }
    group.pins.push(pin);
  }
  return [...cells.values()];
}

// Only tiles intersecting the actual screen, with no surrounding buffer.
// A repeated world can draw the same tile twice from one decoded image.
export function visibleTiles(view) {
  const scale = worldSize(view);
  const side = 2 ** view.zoom;
  const size = scale / side;
  const left = view.x * scale - view.width / 2, top = view.y * scale - view.height / 2;
  const tiles = [];
  for (let i = Math.floor(left / size); i < Math.ceil((left + view.width) / size); i++) {
    for (let j = Math.max(0, Math.floor(top / size)); j < Math.min(side, Math.ceil((top + view.height) / size)); j++) {
      const column = ((i % side) + side) % side;
      tiles.push({ column, row: j, zoom: view.zoom, size, x: size * i - left, y: size * j - top });
    }
  }
  return tiles;
}
