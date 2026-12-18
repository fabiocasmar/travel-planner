import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPoint, screenPoint } from '../src/domain/geography.mjs';
import { drawVisitTrace } from '../src/ui/map-canvas.mjs';

const pin = (lat, lon, day = 1) => ({ point: projectPoint(lat, lon), day });
const viewport = { width: 320, height: 300, x: .5, y: .5 };

function segments(pins, view) {
  const lines = [];
  let start, path, pattern = [];
  drawVisitTrace({
    save() {}, restore() {},
    beginPath() { path = []; },
    setLineDash(values) { pattern = values; },
    moveTo(x, y) { start = [x, y]; },
    lineTo(x, y) { path.push([...start, x, y]); },
    stroke() {
      if (!pattern.length) return;
      assert.deepEqual(pattern, [8, 5]);
      for (const coords of path) {
        const [x, y, toX, toY] = coords;
        for (const a of [x, toX]) assert.ok(a >= -4.001 && a <= view.width + 4.001, 'longitude clipped');
        for (const b of [y, toY]) assert.ok(b >= -4.001 && b <= view.height + 4.001, 'latitude clipped');
        lines.push({ x, y, toX, toY, offset: this.lineDashOffset ?? 0 });
      }
    },
  }, pins, view);
  return lines;
}

test('intercontinental routes keep only the visible part of each dashed leg at close zoom', () => {
  const pins = [pin(35.68, 139.69), pin(40.71, -74.01), pin(42.36, -71.06)];
  for (const zoom of [15, 18]) {
    const view = { ...viewport, zoom, ...pins[1].point };
    const lines = segments(pins, view);
    assert.equal(lines.length, 2);
    assert.ok(Math.abs(lines[0].toX - 160) < .001 && Math.abs(lines[0].toY - 150) < .001);
    assert.equal(lines[1].x, 160);
    assert.equal(lines[1].y, 150);
    assert.deepEqual(segments(pins, { ...viewport, zoom }), []);
  }
});

test('clipping keeps the dash phase anchored when panning across a long leg', () => {
  const pins = [pin(0, -45), pin(0, 45)];
  for (const x of [.5, .500003]) {
    const view = { ...viewport, x, zoom: 18 };
    const [line] = segments(pins, view);
    assert.ok(line.x <= 0 && line.toX >= view.width);
    assert.ok(Math.abs(line.offset - (line.x - screenPoint(pins[0].point, view).x) % 13) < .001);
    const [reverse] = segments([...pins].reverse(), view);
    assert.ok(reverse.x >= view.width && reverse.toX <= 0);
    assert.deepEqual(segments([pin(20, -45), pin(20, 45)], view), []);
  }
});

test('wrapped legs use the short arc, with gaps and changes of day breaking the path', () => {
  const pins = [pin(0, 179), pin(0, -179)];
  const edges = segments(pins, { ...viewport, zoom: 0 });
  assert.equal(edges.length, 2);
  assert.ok(edges.every(line => Math.abs(line.x - line.toX) < 2));
  assert.deepEqual(segments(pins, { ...viewport, zoom: 18 }), []);
  assert.equal(segments(pins, { ...viewport, x: 0, zoom: 18 }).length, 1);
  const view = { ...viewport, zoom: 15 };
  assert.deepEqual(segments([pin(-50, 0), { point: null }, pin(50, 0), pin(-50, 0, 2)], view), []);
  const [vertical] = segments([pin(-50, 0), pin(50, 0)], view);
  assert.ok(vertical.y >= view.height && vertical.toY <= 0);
});
