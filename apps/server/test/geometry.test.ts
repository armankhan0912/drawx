import assert from "node:assert/strict";
import { test } from "node:test";
import { distanceToSegment, hitTest, moveStroke, shapeBounds } from "../../web/canvas/geometry.js";
import { visibleInViewport } from "../../web/canvas/renderer.js";

const style = { id: "a", color: "white", strokeWidth: 4 };
const visible = visibleInViewport({ x: 0, y: 0, zoom: 1 }, 100, 100);

test("viewport handles negative dimensions, stroke thickness, camera pan and zoom", () => {
  const zoomed = visibleInViewport({ x: -200, y: -100, zoom: 2 }, 100, 100);
  for (const kind of ["rect", "line", "diamond", "ellipse"] as const) {
    const shape = { ...style, kind, x: 185, y: 105, width: -34, height: -15 };
    assert.equal(visible(shape), false);
    assert.equal(zoomed(shape), true);
    assert.equal(zoomed(moveStroke(shape, 5, 0)), false);
    assert.equal(zoomed(moveStroke(shape, 0, -60)), false);
    assert.equal(zoomed(moveStroke(shape, -100, 0)), false);
    assert.equal(zoomed(moveStroke(shape, 0, 15)), false);
  }
});

test("a short arrow can overlap the viewport even when its shaft is outside", () => {
  const arrow = { ...style, kind: "arrow" as const, x: 106, y: 50, width: 3, height: 0 };
  assert.equal(visible({ ...arrow, kind: "line" }), false);
  assert.equal(visible(arrow), true);
  assert.equal(visible(moveStroke(arrow, 10, 0)), false);
});

test("freehand culling considers the entire path and does not reuse bounds after a move", () => {
  for (const kind of ["pencil", "eraser"] as const) {
    const points = [{ x: -20, y: -10 }, { x: 103, y: 50 }, { x: -10, y: -50 }];
    const stroke = { kind, id: "1", color: "black", width: 6, points };
    assert.deepEqual(shapeBounds(stroke), { left: -23, top: -53, right: 106, bottom: 53 });
    assert.equal(visible(stroke), true);
    const moved = moveStroke(stroke, -150, 0);
    assert.equal(visible(moved), false);
    assert.equal(visible(stroke), true);
    assert.deepEqual(points[0], { x: -20, y: -10 });
    assert.equal(visible({ ...stroke, points: [{ x: -2, y: 25 }] }), true);
  }
});

test("text culling uses the rounded screen font size and actual glyph overhang", () => {
  const label = { kind: "text" as const, text: "A", fontSize: 17, x: 70, y: 10, color: "white", id: "1" };
  const check = visibleInViewport({ x: 0, y: 0, zoom: 1.5 }, 100, 100, (_, size) => {
    assert.equal(size, 26);
    return {
      actualBoundingBoxLeft: 6, actualBoundingBoxRight: 20,
      actualBoundingBoxAscent: 2, actualBoundingBoxDescent: 24,
    };
  });
  assert.equal(check(label), true);
  assert.equal(check(moveStroke(label, 5, 0)), false);
  assert.equal(check(moveStroke(label, -75, -25)), true);
  assert.equal(check(moveStroke(label, -75, -30)), false);
  assert.equal(check(moveStroke(label, -100, 0)), false);
});

test("hit testing keeps topmost order and handles zero-length and finite segments", () => {
  const line = { ...style, kind: "line" as const, x: 0, y: 0, width: 40, height: 40 };
  const top = { ...line, id: "top" };
  assert.equal(hitTest([line, top], { x: 10, y: 10 }), top);
  assert.equal(hitTest([line], { x: 40, y: 0 }), null);
  const origin = { x: 0, y: 0 };
  assert.equal(distanceToSegment({ x: 3, y: 4 }, origin, origin), 5);
  assert.equal(distanceToSegment({ x: 11, y: 0 }, origin, { x: 5, y: 0 }), 6);
});
