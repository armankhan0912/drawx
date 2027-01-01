import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { BoardReplica } from "../../web/collaboration/replica.js";
import { fixture, pencil } from "./fixture.js";

let app: Awaited<ReturnType<typeof fixture>>;
before(async () => { app = await fixture(); });
after(async () => { await app?.close(); });

test("invalid board creation and unknown boards are rejected", async () => {
  const response = await fetch(app.http + "/boards", { method: "POST", body: "{}" });
  assert.equal(response.status, 400);
  const stranger = await app.connect(crypto.randomUUID(), "guest");
  assert.match((await stranger.next("error")).message, /does not exist/);
});

test("only owners can open a room, and closing it removes guests", async () => {
  const boardId = await app.create();
  const blocked = await app.connect(boardId, "guest");
  assert.match((await blocked.next("error")).message, /private/);
  const owner = await app.connect(boardId, "owner");
  await owner.next("welcome");
  owner.send({ type: "collab", enabled: true, boardId });
  await owner.next("collab");
  const guest = await app.connect(boardId, "guest");
  assert.equal((await guest.next("welcome")).owner, false);
  guest.send({ type: "collab", enabled: false, boardId });
  guest.send({ type: "cursor", boardId, x: 42, y: 7 });
  assert.equal((await owner.next("cursor")).x, 42);
  const closed = once(guest.socket, "close");
  owner.send({ type: "collab", boardId, enabled: false });
  assert.equal((await owner.next("collab")).enabled, false);
  assert.match((await guest.next("error")).message, /private/);
  await closed;
  assert.equal((await app.store.readBoard(boardId))?.collab, false);
});

test("presence and previews stay temporary, malformed and cross-room edits are ignored", async () => {
  const { owner, boardId } = await app.openBoard();
  const other = await app.create();
  const guest = await app.connect(boardId, "guest");
  assert.deepEqual((await guest.next("welcome")).peers.map(p => p.id), ["owner"]);
  guest.socket.send("{");
  guest.socket.send(JSON.stringify({ type: "stroke", boardId, stroke: { kind: "bogus" } }));
  guest.send({ type: "stroke", boardId: other, stroke: pencil("wrong-room") });
  guest.send({ type: "preview", boardId, stroke: pencil("draft") });
  assert.deepEqual((await owner.next("preview")).stroke, pencil("draft"));
  guest.socket.close();
  assert.equal((await owner.next("cursor-left")).clientId, "guest");
  for (const id of [boardId, other]) assert.deepEqual((await app.store.readBoard(id))?.strokes, []);
});

test("add, move, erase and clear are persisted before remote delivery", async () => {
  const { owner, boardId } = await app.openBoard();
  const guest = await app.connect(boardId, "guest");
  await guest.next("welcome");
  for (const x of [10, 80]) {
    const stroke = pencil("one", x);
    owner.send({ type: "stroke", boardId, stroke });
    assert.deepEqual((await guest.next("stroke")).stroke, stroke);
    assert.deepEqual((await app.store.readBoard(boardId))?.strokes, [stroke]);
  }
  owner.send({ type: "delete", boardId, strokeId: "one" });
  await guest.next("delete");
  assert.deepEqual((await app.store.readBoard(boardId))?.strokes, []);
  owner.send({ type: "stroke", boardId, stroke: pencil("two") });
  owner.send({ type: "clear", boardId });
  await guest.next("stroke");
  await guest.next("clear");
  assert.deepEqual((await app.store.readBoard(boardId))?.strokes, []);
});

test("concurrent moves converge on the same stroke for both editors, observer and saved board", async () => {
  const { owner, boardId } = await app.openBoard();
  const original = pencil("shared");
  owner.send({ type: "stroke", boardId, stroke: original, operationId: crypto.randomUUID() });
  assert.equal((await owner.next("ack")).version, 1);
  const guest = await app.connect(boardId, "guest");
  const observer = await app.connect(boardId, "observer");
  const initial = await guest.next("welcome");
  await observer.next("welcome");
  const a = new BoardReplica(initial.strokes, initial.version);
  const b = new BoardReplica(initial.strokes, initial.version);
  const first = a.submit({ type: "stroke", boardId, stroke: pencil("shared", 100) });
  const second = b.submit({ type: "stroke", boardId, stroke: pencil("shared", 200) });
  owner.send(first);
  guest.send(second);
  const v2 = await observer.next("stroke");
  const v3 = await observer.next("stroke");
  assert.deepEqual([v2.version, v3.version], [2, 3]);
  const ownerFirst = v2.operationId === first.operationId;
  const [early, late] = ownerFirst ? [owner, guest] : [guest, owner];
  const [earlyState, lateState] = ownerFirst ? [a, b] : [b, a];
  const expected = [v3.stroke];
  assert.deepEqual(earlyState.receive(await early.next("ack")), [v2.stroke]);
  // Reapplying the still-pending move avoids a visible jump to the earlier edit.
  assert.deepEqual(lateState.receive(await late.next("stroke")), expected);
  assert.deepEqual(earlyState.receive(await early.next("stroke")), expected);
  assert.deepEqual(lateState.receive(await late.next("ack")), expected);
  assert.deepEqual((await app.store.readBoard(boardId))?.strokes, expected);
});

test("a version gap or an unknown ack requires resynchronization", () => {
  const boardId = crypto.randomUUID();
  const replica = new BoardReplica([], 5);
  assert.equal(replica.receive({ type: "clear", boardId, version: 7 }), null);
  assert.equal(replica.receive({ type: "ack", operationId: crypto.randomUUID(), version: 6 }), null);
  assert.deepEqual(replica.receive({ type: "stroke", boardId, version: 6, stroke: pencil("saved") }), [pencil("saved")]);
});

test("failed writes do not leak into welcome snapshots or get acknowledged", async () => {
  const { owner, boardId } = await app.openBoard();
  const observer = await app.connect(boardId, "observer");
  await observer.next("welcome");
  const commit = app.store.commit;
  app.store.commit = async () => { throw new Error("temporary storage outage"); };
  try {
    owner.send({ type: "stroke", boardId, operationId: crypto.randomUUID(), stroke: pencil("lost") });
    await owner.next("error");
    await observer.next("cursor-left");
    const late = await app.connect(boardId, "late");
    const state = await late.next("welcome");
    assert.deepEqual(state.strokes, []);
    assert.equal(state.version, 0);
  } finally {
    app.store.commit = commit;
  }
  observer.send({ type: "clear", boardId, operationId: crypto.randomUUID() });
  assert.equal((await observer.next("ack")).version, 1);
});
