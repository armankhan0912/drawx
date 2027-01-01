import type { Stroke } from "@drawx/protocol";
import { arrowTips, measureText, shapeBounds } from "./geometry";

type Camera = { x: number; y: number; zoom: number };
type TextStroke = Extract<Stroke, { kind: "text" }>;
type Ink = Pick<TextMetrics, "actualBoundingBoxLeft" | "actualBoundingBoxRight" |
  "actualBoundingBoxAscent" | "actualBoundingBoxDescent">;

const boxes = new WeakMap<Stroke, ReturnType<typeof shapeBounds>>();
const textBoxes = new WeakMap<TextStroke, { size: number; ink: Ink }>();

function textSize(stroke: TextStroke, camera: Camera) {
  return Math.max(1, Math.round(stroke.fontSize * camera.zoom));
}

function textInk(stroke: TextStroke, size: number) {
  const cached = textBoxes.get(stroke);
  if (cached?.size === size) return cached.ink;
  const ink = measureText(stroke.text, size);
  if (ink) textBoxes.set(stroke, { size, ink });
  return ink;
}

// Call only for immutable, committed objects. Drafts change in place and bypass the cache.
export function visibleInViewport(
  camera: Camera,
  width: number,
  height: number,
  measure: (stroke: TextStroke, size: number) => Ink | null = textInk,
) {
  // Allow a CSS pixel for antialiasing on each edge.
  const left = (-1 - camera.x) / camera.zoom;
  const top = (-1 - camera.y) / camera.zoom;
  const right = (width + 1 - camera.x) / camera.zoom;
  const bottom = (height + 1 - camera.y) / camera.zoom;
  return (stroke: Stroke) => {
    if (stroke.kind === "text") {
      // drawSharpText snaps both the position and the font size in screen space.
      const ink = measure(stroke, textSize(stroke, camera));
      if (!ink) return true;
      const x = Math.round(stroke.x * camera.zoom + camera.x);
      const y = Math.round(stroke.y * camera.zoom + camera.y);
      return !(x - ink.actualBoundingBoxLeft > width + 1 || x + ink.actualBoundingBoxRight < -1 ||
        y - ink.actualBoundingBoxAscent > height + 1 || y + ink.actualBoundingBoxDescent < -1);
    }
    let box = boxes.get(stroke);
    if (!box) {
      box = shapeBounds(stroke);
      boxes.set(stroke, box);
    }
    return box.right >= left && box.left <= right && box.bottom >= top && box.top <= bottom;
  };
}

export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  if (stroke.kind === "eraser") {
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    drawPencil(ctx, stroke.points, "#000000", stroke.width);
    ctx.restore();
    return;
  }
  if (stroke.kind === "pencil") {
    drawPencil(ctx, stroke.points, stroke.color, stroke.width);
    return;
  }
  if (stroke.kind === "text") return;

  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.kind === "line" || stroke.kind === "arrow") {
    const end = { x: stroke.x + stroke.width, y: stroke.y + stroke.height };
    ctx.beginPath();
    ctx.moveTo(stroke.x, stroke.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    if (stroke.kind === "arrow") {
      ctx.beginPath();
      for (const tip of arrowTips(stroke)) {
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(tip.x, tip.y);
      }
      ctx.stroke();
    }
    return;
  }

  const x = Math.min(stroke.x, stroke.x + stroke.width);
  const y = Math.min(stroke.y, stroke.y + stroke.height);
  const width = Math.abs(stroke.width);
  const height = Math.abs(stroke.height);
  if (stroke.kind === "rect") {
    ctx.strokeRect(x, y, width, height);
    return;
  }
  if (stroke.kind === "diamond") {
    ctx.beginPath();
    ctx.moveTo(x + width / 2, y);
    ctx.lineTo(x + width, y + height / 2);
    ctx.lineTo(x + width / 2, y + height);
    ctx.lineTo(x, y + height / 2);
    ctx.closePath();
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.ellipse(x + width / 2, y + height / 2, Math.max(width / 2, 0.01), Math.max(height / 2, 0.01), 0, 0, Math.PI * 2);
  ctx.stroke();
}

export function drawSharpText(
  ctx: CanvasRenderingContext2D,
  stroke: TextStroke,
  camera: Camera,
  scale: number,
) {
  const transform = ctx.getTransform();
  const size = textSize(stroke, camera);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.font = `${size}px sans-serif`;
  ctx.fillStyle = stroke.color;
  ctx.textBaseline = "top";
  ctx.fillText(stroke.text, Math.round(stroke.x * camera.zoom + camera.x), Math.round(stroke.y * camera.zoom + camera.y));
  ctx.setTransform(transform);
}

function drawPencil(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number }[],
  color: string,
  width: number,
) {
  if (points.length === 0) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  if (points.length === 1) ctx.lineTo(points[0].x + 0.01, points[0].y);
  else {
    for (let index = 1; index < points.length; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }
  }
  ctx.stroke();
}
