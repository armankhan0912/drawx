import { MAX_APPEND_POINTS, type ClientMessage, type Stroke } from "@drawx/protocol";

type Pencil = Extract<Stroke, { kind: "pencil" }>;

// One stream per freehand gesture. The full stroke still commits independently.
export function pencilPreview(boardId: string, stroke: Pencil, send: (message: ClientMessage) => void) {
  let sent = stroke.points.length;
  let frame: number | undefined;
  send({ type: "preview", boardId, stroke });

  function flush() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    while (sent < stroke.points.length) {
      const points = stroke.points.slice(sent, sent + MAX_APPEND_POINTS);
      send({ type: "preview-append", boardId, strokeId: stroke.id, offset: sent, points });
      sent += points.length;
    }
  }

  return {
    update() {
      if (stroke.points.length - sent >= MAX_APPEND_POINTS) flush();
      else if (frame === undefined) frame = requestAnimationFrame(flush);
    },
    flush,
    cancel() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}
