import { z } from "zod";

export const pointSchema = z.object({
  x: z.number(),
  y: z.number(),
});

const idSchema = z.string().min(1);
const colorSchema = z.string().min(1);

export const pencilStrokeSchema = z.object({
  id: idSchema,
  kind: z.literal("pencil"),
  points: z.array(pointSchema).min(1),
  color: colorSchema,
  width: z.number().positive(),
});

export const eraserStrokeSchema = pencilStrokeSchema.extend({
  kind: z.literal("eraser"),
});

const boxFields = {
  id: idSchema,
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  color: colorSchema,
  strokeWidth: z.number().positive(),
};

export const rectStrokeSchema = z.object({ ...boxFields, kind: z.literal("rect") });
export const diamondStrokeSchema = z.object({ ...boxFields, kind: z.literal("diamond") });
export const ellipseStrokeSchema = z.object({ ...boxFields, kind: z.literal("ellipse") });
export const lineStrokeSchema = z.object({ ...boxFields, kind: z.literal("line") });
export const arrowStrokeSchema = z.object({ ...boxFields, kind: z.literal("arrow") });
export const textStrokeSchema = z.object({
  id: idSchema,
  kind: z.literal("text"),
  x: z.number(),
  y: z.number(),
  text: z.string().min(1).max(200),
  color: colorSchema,
  fontSize: z.number().positive(),
});

export const strokeSchema = z.discriminatedUnion("kind", [
  pencilStrokeSchema,
  eraserStrokeSchema,
  rectStrokeSchema,
  diamondStrokeSchema,
  ellipseStrokeSchema,
  lineStrokeSchema,
  arrowStrokeSchema,
  textStrokeSchema,
]);

export const peerSchema = z.object({
  id: idSchema,
  name: z.string(),
  color: colorSchema,
  x: z.number(),
  y: z.number(),
});

export const joinMessageSchema = z.object({
  type: z.literal("join"),
  boardId: z.string().uuid(),
  clientId: idSchema,
  name: z.string().min(1).max(24),
  color: colorSchema,
});

export const strokeMessageSchema = z.object({
  type: z.literal("stroke"),
  operationId: z.string().uuid().optional(),
  boardId: z.string().uuid(),
  stroke: strokeSchema,
  index: z.number().int().nonnegative().optional(),
});

export const deleteMessageSchema = z.object({
  type: z.literal("delete"),
  operationId: z.string().uuid().optional(),
  boardId: z.string().uuid(),
  strokeId: idSchema,
});

export const clearMessageSchema = z.object({
  type: z.literal("clear"),
  operationId: z.string().uuid().optional(),
  boardId: z.string().uuid(),
});

export const cursorMessageSchema = z.object({
  type: z.literal("cursor"),
  boardId: z.string().uuid(),
  x: z.number(),
  y: z.number(),
});

export const previewMessageSchema = z.object({
  type: z.literal("preview"),
  boardId: z.string().uuid(),
  stroke: strokeSchema.nullable(),
});

export const MAX_APPEND_POINTS = 32;

export const previewAppendSchema = z.object({
  type: z.literal("preview-append"),
  boardId: z.string().uuid(),
  strokeId: idSchema,
  offset: z.number().int().positive(),
  points: z.array(pointSchema).min(1).max(MAX_APPEND_POINTS),
});

export const collabMessageSchema = z.object({
  type: z.literal("collab"),
  boardId: z.string().uuid(),
  enabled: z.boolean(),
});

export const clientMessageSchema = z.discriminatedUnion("type", [
  joinMessageSchema,
  strokeMessageSchema,
  deleteMessageSchema,
  clearMessageSchema,
  cursorMessageSchema,
  previewMessageSchema,
  previewAppendSchema,
  collabMessageSchema,
]);

const version = z.number().int().nonnegative();

export const welcomeMessageSchema = z.object({
  type: z.literal("welcome"),
  version,
  strokes: z.array(strokeSchema),
  peers: z.array(peerSchema),
  owner: z.boolean(),
  collab: z.boolean(),
});

export const collabStartedMessageSchema = z.object({
  type: z.literal("collab"),
  enabled: z.boolean(),
});

export const serverCursorMessageSchema = cursorMessageSchema.extend({
  clientId: idSchema,
  name: z.string(),
  color: colorSchema,
});

export const serverPreviewMessageSchema = previewMessageSchema.extend({
  clientId: idSchema,
});

export const cursorLeftMessageSchema = z.object({
  type: z.literal("cursor-left"),
  clientId: idSchema,
});

export const errorMessageSchema = z.object({
  type: z.literal("error"),
  message: z.string(),
});

export const serverMessageSchema = z.discriminatedUnion("type", [
  welcomeMessageSchema,
  z.object({ type: z.literal("ack"), operationId: z.string().uuid(), version }),
  strokeMessageSchema.extend({ version }),
  deleteMessageSchema.extend({ version }),
  clearMessageSchema.extend({ version }),
  serverCursorMessageSchema,
  serverPreviewMessageSchema,
  previewAppendSchema.extend({ clientId: idSchema }),
  cursorLeftMessageSchema,
  collabStartedMessageSchema,
  errorMessageSchema,
]);

export type Stroke = z.infer<typeof strokeSchema>;
export type Peer = z.infer<typeof peerSchema>;
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;

export type BoardEdit = Extract<ClientMessage, { type: "stroke" | "delete" | "clear" }>;

// Shared by optimistic reconciliation, the room's committed state and snapshot replay.
export function applyEdit(strokes: Stroke[], edit: BoardEdit): Stroke[] {
  if (edit.type === "clear") return [];
  if (edit.type === "delete") return strokes.filter(stroke => stroke.id !== edit.strokeId);
  const next = strokes.slice();
  const existing = next.findIndex(stroke => stroke.id === edit.stroke.id);
  if (existing !== -1) next[existing] = edit.stroke;
  else if (edit.index !== undefined) next.splice(edit.index, 0, edit.stroke);
  else next.push(edit.stroke);
  return next;
}
