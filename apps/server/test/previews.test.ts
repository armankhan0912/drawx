import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MAX_APPEND_POINTS, type ClientMessage } from "@drawx/protocol";
import { pencilPreview } from "../../web/collaboration/pencil-preview.js";
import { fixture, pencil } from "./fixture.js";

test("pencil previews coalesce by frame and send each new point exactly once", t => {
  const frames = new Map<number, FrameRequestCallback>();
  let handle = 0;
  const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
  globalThis.requestAnimationFrame = callback => {
    frames.set(++handle, callback);
    return handle;
  };
  globalThis.cancelAnimationFrame = id => { frames.delete(id); };
  t.after(() => {
    if (requestAnimationFrame) globalThis.requestAnimationFrame = requestAnimationFrame;
    else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    if (cancelAnimationFrame) globalThis.cancelAnimationFrame = cancelAnimationFrame;
    else Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
  });

  const messages: ClientMessage[] = [];
  const boardId = crypto.randomUUID();
  const stroke = pencil("draft");
  const preview = pencilPreview(boardId, stroke, message => messages.push(structuredClone(message)));
  const addPoint = () => {
    stroke.points.push({ x: stroke.points.length, y: 5 });
    preview.update();
  };
  addPoint();
  addPoint();
  assert.equal(frames.size, 1);
  assert.deepEqual(messages, [{ type: "preview", boardId, stroke: pencil("draft") }]);
  frames.get(handle)!(0);
  frames.clear();
  assert.deepEqual(messages[1], {
    type: "preview-append", boardId, strokeId: stroke.id, offset: 1, points: stroke.points.slice(1),
  });

  for (let i = 0; i < MAX_APPEND_POINTS; i++) addPoint();
  assert.equal(frames.size, 0);
  assert.deepEqual(messages[2], {
    type: "preview-append", boardId, strokeId: stroke.id, offset: 3, points: stroke.points.slice(3),
  });
  addPoint();
  preview.flush();
  preview.flush();
  assert.equal(frames.size, 0);
  assert.deepEqual(messages[3], {
    type: "preview-append", boardId, strokeId: stroke.id, offset: 3 + MAX_APPEND_POINTS,
    points: stroke.points.slice(-1),
  });
  addPoint();
  preview.cancel();
  assert.equal(frames.size, 0);
  assert.equal(messages.length, 4);
});

let app: Awaited<ReturnType<typeof fixture>>;
before(async () => { app = await fixture(); });
after(async () => { await app?.close(); });

test("late joiners receive the current prefix and only valid, contiguous appends", async () => {
  const { boardId, owner } = await app.openBoard();
  const viewer = await app.connect(boardId, "viewer");
  await viewer.next("welcome");
  const draft = pencil("draft");
  const append = {
    type: "preview-append" as const, boardId, strokeId: draft.id, offset: 1,
    points: [{ x: 1, y: 5 }, { x: 2, y: 5 }],
  };
  owner.send(append); // No active gesture yet.
  owner.send({ type: "preview", boardId, stroke: draft });
  assert.deepEqual((await viewer.next("preview")).stroke, draft);
  owner.send({ ...append, offset: 2 });
  owner.send({ ...append, strokeId: "other" });
  owner.send({ ...append, points: [] });
  owner.send({ ...append, points: Array(MAX_APPEND_POINTS + 1).fill({ x: 3, y: 5 }) });
  owner.socket.send(JSON.stringify({ ...append, points: [{ x: "invalid", y: 1 }] }));
  owner.send(append);
  assert.deepEqual(await viewer.next("preview-append"), { ...append, clientId: "owner" });

  const late = await app.connect(boardId, "late");
  assert.deepEqual((await late.next("welcome")).strokes, []);
  const prefix = { ...draft, points: [...draft.points, ...append.points] };
  assert.deepEqual((await late.next("preview")).stroke, prefix);
  owner.send(append); // Duplicate.
  const tail = { ...append, offset: prefix.points.length, points: [{ x: 3, y: 5 }] };
  owner.send(tail);
  for (const peer of [viewer, late]) {
    assert.deepEqual(await peer.next("preview-append"), { ...tail, clientId: "owner" });
  }
  assert.deepEqual((await app.store.readBoard(boardId))?.strokes, []);

  owner.send({ type: "preview", boardId, stroke: null });
  owner.send({ ...tail, offset: 4 }); // Cannot append after the gesture ends.
  const stroke = { ...prefix, points: [...prefix.points, ...tail.points] };
  owner.send({ type: "stroke", boardId, stroke });
  for (const peer of [viewer, late]) {
    assert.equal((await peer.next("preview")).stroke, null);
    assert.deepEqual((await peer.next("stroke")).stroke, stroke);
  }
  assert.deepEqual((await app.store.readBoard(boardId))?.strokes, [stroke]);
  const newest = await app.connect(boardId, "newest");
  assert.deepEqual((await newest.next("welcome")).strokes, [stroke]);
  // An ordered cursor message acts as a barrier for any stale preview replay.
  owner.send({ type: "cursor", boardId, x: 4, y: 5 });
  await newest.next("cursor");
});

test("disconnecting mid-stroke removes the prefix without persisting it", async () => {
  const { boardId, owner } = await app.openBoard();
  const artist = await app.connect(boardId, "artist");
  await artist.next("welcome");
  artist.send({ type: "preview", boardId, stroke: pencil("partial") });
  await owner.next("preview");
  artist.socket.close();
  assert.equal((await owner.next("cursor-left")).clientId, "artist");
  const late = await app.connect(boardId, "late");
  assert.deepEqual((await late.next("welcome")).strokes, []);
  owner.send({ type: "cursor", boardId, x: 4, y: 5 });
  await late.next("cursor");
  assert.deepEqual((await app.store.readBoard(boardId))?.strokes, []);
});

test("commits and a board clear invalidate cached previews even without an explicit end", async () => {
  const { boardId, owner } = await app.openBoard();
  const artist = await app.connect(boardId, "artist");
  await artist.next("welcome");
  const stroke = pencil("finished");
  artist.send({ type: "preview", boardId, stroke });
  artist.send({ type: "stroke", boardId, stroke });
  await owner.next("preview");
  await owner.next("stroke");
  const viewer = await app.connect(boardId, "viewer");
  assert.deepEqual((await viewer.next("welcome")).strokes, [stroke]);
  const draft = pencil("unfinished");
  artist.send({ type: "preview", boardId, stroke: draft });
  assert.deepEqual((await viewer.next("preview")).stroke, draft);
  owner.send({ type: "clear", boardId });
  await viewer.next("clear");
  const late = await app.connect(boardId, "late");
  assert.deepEqual((await late.next("welcome")).strokes, []);
  artist.send({ type: "cursor", boardId, x: 2, y: 5 });
  await late.next("cursor");
});
