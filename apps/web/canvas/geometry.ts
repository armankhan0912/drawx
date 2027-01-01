import type { Stroke } from "@drawx/protocol";

type Point = { x: number; y: number };
type Bounds = { left: number; right: number; top: number; bottom: number };
type Shape = Exclude<Stroke, { kind: "text" }>;

export function arrowTips(stroke: Extract<Stroke, { kind: "arrow" }>) {
  const angle = Math.atan2(stroke.height, stroke.width);
  const head = Math.max(14, stroke.strokeWidth * 4);
  return [angle - 0.45, angle + 0.45].map(a => ({
    x: stroke.x + stroke.width - head * Math.cos(a),
    y: stroke.y + stroke.height - head * Math.sin(a),
  }));
}

// Bounds include round caps and joins, as well as the full arrowhead.
export function shapeBounds(stroke: Shape): Bounds {
  if (stroke.kind === "pencil" || stroke.kind === "eraser") {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const point of stroke.points) {
      left = Math.min(left, point.x);
      right = Math.max(right, point.x);
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    }
    const r = stroke.width / 2;
    if (stroke.points.length === 1) right += 0.01;
    return { left: left - r, right: right + r, top: top - r, bottom: bottom + r };
  }
  const { x, y, width, height } = stroke;
  const r = stroke.strokeWidth / 2 + (stroke.kind === "ellipse" ? 0.01 : 0);
  const box = {
    left: Math.min(x, x + width) - r,
    right: Math.max(x, x + width) + r,
    top: Math.min(y, y + height) - r,
    bottom: Math.max(y, y + height) + r,
  };
  if (stroke.kind === "arrow") {
    for (const tip of arrowTips(stroke)) {
      box.left = Math.min(box.left, tip.x - r);
      box.right = Math.max(box.right, tip.x + r);
      box.top = Math.min(box.top, tip.y - r);
      box.bottom = Math.max(box.bottom, tip.y + r);
    }
  }
  return box;
}

export function moveStroke(stroke: Stroke, dx: number, dy: number): Stroke {
  if (stroke.kind === "pencil" || stroke.kind === "eraser") {
    return {
      ...stroke,
      points: stroke.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
    };
  }
  return { ...stroke, x: stroke.x + dx, y: stroke.y + dy };
}

export function hitTest(strokes: Stroke[], point: Point) {
  for (let index = strokes.length - 1; index >= 0; index -= 1) {
    const stroke = strokes[index];
    if (stroke && hits(stroke, point)) return stroke;
  }
  return null;
}

function hits(stroke: Stroke, point: Point) {
  if (stroke.kind === "pencil" || stroke.kind === "eraser") {
    const limit = stroke.width / 2 + 6;
    for (let index = 0; index < stroke.points.length; index += 1) {
      const start = stroke.points[index];
      const end = stroke.points[index + 1] ?? start;
      if (start && end && distanceToSegment(point, start, end) <= limit) return true;
    }
    return false;
  }
  if (stroke.kind === "line" || stroke.kind === "arrow") {
    return (
      distanceToSegment(point, { x: stroke.x, y: stroke.y }, { x: stroke.x + stroke.width, y: stroke.y + stroke.height }) <=
      stroke.strokeWidth / 2 + 6
    );
  }
  if (stroke.kind === "text") {
    const box = textBounds(stroke);
    return point.x >= box.x - 6 && point.x <= box.x + box.width + 6 && point.y >= box.y - 6 && point.y <= box.y + box.height + 6;
  }
  const x = Math.min(stroke.x, stroke.x + stroke.width) - 6;
  const y = Math.min(stroke.y, stroke.y + stroke.height) - 6;
  const width = Math.abs(stroke.width) + 12;
  const height = Math.abs(stroke.height) + 12;
  return point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
}

function textBounds(stroke: { x: number; y: number; text: string; fontSize: number }) {
  const width = measureTextWidth(stroke.text, stroke.fontSize);
  return { x: stroke.x, y: stroke.y, width, height: stroke.fontSize };
}

let textMeasure: CanvasRenderingContext2D | null = null;

export function measureText(text: string, fontSize: number) {
  if (typeof document === "undefined") return null;
  if (!textMeasure) textMeasure = document.createElement("canvas").getContext("2d");
  if (!textMeasure) return null;
  textMeasure.font = `${fontSize}px sans-serif`;
  textMeasure.textBaseline = "top";
  return textMeasure.measureText(text);
}

export function measureTextWidth(text: string, fontSize: number) {
  return measureText(text, fontSize)?.width ?? text.length * fontSize * 0.55;
}

export function coversText(strokes: Stroke[], next: Extract<Stroke, { kind: "text" }>) {
  const box = textBounds(next);
  return strokes.some(
    (stroke) => stroke.kind === "text" && stroke.id !== next.id && boxesOverlap(box, textBounds(stroke)),
  );
}

export function pointInsideText(strokes: Stroke[], point: Point) {
  return textAt(strokes, point) !== null;
}

export function textAt(strokes: Stroke[], point: Point) {
  for (let index = strokes.length - 1; index >= 0; index -= 1) {
    const stroke = strokes[index];
    if (stroke?.kind === "text" && pointInBox(point, textBounds(stroke))) return stroke;
  }
  return null;
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function pointInBox(point: Point, box: { x: number; y: number; width: number; height: number }) {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

export function distanceToSegment(point: Point, start: Point, end: Point) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / length, 0, 1);
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
