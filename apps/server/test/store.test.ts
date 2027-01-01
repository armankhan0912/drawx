import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createBoardStore, DuplicateOperationError, VersionConflictError } from "../src/store.js";
import { pencil } from "./fixture.js";

const pg = new PGlite();
const db = drizzle(pg);
const store = createBoardStore(db, 3);
const legacy = crypto.randomUUID();

before(async () => {
  await pg.exec(`
    CREATE TABLE boards (
      id text PRIMARY KEY, strokes jsonb NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL, owner_id text, collab boolean NOT NULL DEFAULT false
    )
  `);
  await pg.query("INSERT INTO boards (id, strokes, owner_id, collab) VALUES ($1, $2, 'owner', true)",
    [legacy, JSON.stringify([pencil("old")])]);
  await store.ensureBoardsTable();
  await store.ensureBoardsTable();
});
after(async () => { await pg.close(); });

test("legacy stroke arrays survive migration and serve as version-zero snapshots", async () => {
  const initial = await store.readBoard(legacy);
  assert.equal(initial?.version, 0);
  assert.equal(initial.snapshotVersion, 0);
  assert.equal(initial.ownerId, "owner");
  assert.equal(initial.collab, true);
  assert.deepEqual(initial.strokes, [pencil("old")]);
  await store.commit(legacy, 0, { type: "stroke", boardId: legacy, stroke: pencil("new") });
  const { rows } = await pg.query("SELECT strokes FROM boards WHERE id = $1", [legacy]);
  assert.deepEqual(rows, [{ strokes: [pencil("old")] }]);
  assert.deepEqual((await store.readBoard(legacy))?.strokes, [pencil("old"), pencil("new")]);
});

test("snapshot and replay preserve drawing order, moves, erase, restore and clear", async () => {
  const boardId = crypto.randomUUID();
  await store.insertBoard(boardId, "owner");
  await store.commit(boardId, 0, { boardId, type: "stroke", stroke: pencil("a") });
  await store.commit(boardId, 1, { boardId, type: "stroke", stroke: pencil("b") });
  await store.commit(boardId, 2, { boardId, type: "stroke", stroke: pencil("a", 55) });
  await store.commit(boardId, 3, { boardId, type: "delete", strokeId: "a" });
  await store.commit(boardId, 4, { boardId, type: "stroke", stroke: pencil("c"), index: 0 });

  const reloaded = await createBoardStore(db).readBoard(boardId);
  assert.equal(reloaded?.snapshotVersion, 3);
  assert.equal(reloaded.version, 5);
  assert.deepEqual(reloaded.strokes, [pencil("c"), pencil("b")]);
  const { rows } = await pg.query("SELECT strokes FROM boards WHERE id = $1", [boardId]);
  assert.deepEqual(rows, [{ strokes: [pencil("a", 55), pencil("b")] }]);

  await store.commit(boardId, 5, { boardId, type: "clear" });
  await store.commit(boardId, 6, { boardId, type: "stroke", stroke: pencil("z") });
  const final = await store.readBoard(boardId);
  assert.equal(final?.snapshotVersion, 6);
  assert.equal(final.version, 7);
  assert.deepEqual(final.strokes, [pencil("z")]);
  const history = await pg.query<{ version: number }>(
    "SELECT version FROM board_operations WHERE board_id = $1 ORDER BY version", [boardId]);
  assert.deepEqual(history.rows.map(row => row.version), [1, 2, 3, 4, 5, 6, 7]);
});

test("only one writer advances a shared version, and duplicate IDs roll back the entire commit", async () => {
  const boardId = crypto.randomUUID();
  await store.insertBoard(boardId, "owner");
  const edits = ["a", "b"].map(id => ({
    boardId, type: "stroke" as const, stroke: pencil(id), operationId: crypto.randomUUID(),
  }));
  const results = await Promise.allSettled(edits.map(edit => store.commit(boardId, 0, edit)));
  const winner = results.findIndex(result => result.status === "fulfilled");
  assert.notEqual(winner, -1);
  const loser = results[1 - winner];
  assert.ok(loser.status === "rejected" && loser.reason instanceof VersionConflictError);
  await assert.rejects(store.commit(boardId, 1, edits[winner]), DuplicateOperationError);
  await assert.rejects(store.writeStrokes(boardId, []), VersionConflictError);
  const board = await store.readBoard(boardId);
  assert.equal(board?.version, 1);
  assert.deepEqual(board.strokes, [edits[winner].stroke]);
  assert.equal(await store.commit(boardId, 1, edits[1 - winner]), 2);
});

test("a corrupt operation gap aborts the next snapshot transaction", async () => {
  const boardId = crypto.randomUUID();
  await store.insertBoard(boardId, "owner");
  await store.commit(boardId, 0, { boardId, type: "stroke", stroke: pencil("a") });
  await store.commit(boardId, 1, { boardId, type: "stroke", stroke: pencil("b") });
  await pg.query("DELETE FROM board_operations WHERE board_id = $1 AND version = 1", [boardId]);
  await assert.rejects(store.readBoard(boardId), /gap/);
  await assert.rejects(store.commit(boardId, 2, { boardId, type: "clear" }), /gap/);
  const { rows } = await pg.query("SELECT version, snapshot_version FROM boards WHERE id = $1", [boardId]);
  assert.deepEqual(rows, [{ version: 2, snapshot_version: 0 }]);
});
