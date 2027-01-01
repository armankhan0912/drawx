import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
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
