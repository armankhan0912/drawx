import { and, eq, gt, lte, sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { applyEdit, type BoardEdit, type Stroke } from "@drawx/protocol";

export const boards = pgTable("boards", {
  id: text("id").primaryKey(),
  strokes: jsonb("strokes").$type<Stroke[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  ownerId: text("owner_id"),
  collab: boolean("collab").notNull().default(false),
  version: integer("version").notNull().default(0),
  snapshotVersion: integer("snapshot_version").notNull().default(0),
});

const operations = pgTable("board_operations", {
  boardId: text("board_id").notNull().references(() => boards.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  operationId: text("operation_id"),
  edit: jsonb("edit").$type<BoardEdit>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => [
  primaryKey({ columns: [table.boardId, table.version] }),
  unique().on(table.boardId, table.operationId),
]);

export class VersionConflictError extends Error {}
export class DuplicateOperationError extends VersionConflictError {}

export type BoardStore = ReturnType<typeof createBoardStore>;

export function createBoardStore<T extends PgQueryResultHKT>(db: PgDatabase<T>, snapshotInterval = 100) {
  if (!Number.isSafeInteger(snapshotInterval) || snapshotInterval < 1) {
    throw new RangeError("Snapshot interval must be a positive integer");
  }

  async function ensureBoardsTable() {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS boards (
        id text PRIMARY KEY,
        strokes jsonb NOT NULL,
        created_at timestamptz DEFAULT now() NOT NULL,
        owner_id text,
        collab boolean DEFAULT false NOT NULL
      )
    `);
    await db.execute(sql`ALTER TABLE boards ADD COLUMN IF NOT EXISTS owner_id text`);
    await db.execute(sql`ALTER TABLE boards ADD COLUMN IF NOT EXISTS collab boolean DEFAULT false NOT NULL`);
    // Existing stroke arrays are already valid snapshots at version zero.
    await db.execute(sql`ALTER TABLE boards ADD COLUMN IF NOT EXISTS version integer DEFAULT 0 NOT NULL`);
    await db.execute(sql`ALTER TABLE boards ADD COLUMN IF NOT EXISTS snapshot_version integer DEFAULT 0 NOT NULL`);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS board_operations (
        board_id text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        version integer NOT NULL,
        operation_id text,
        edit jsonb NOT NULL,
        created_at timestamptz DEFAULT now() NOT NULL,
        PRIMARY KEY (board_id, version),
        UNIQUE (board_id, operation_id)
      )
    `);
  }

  async function insertBoard(id: string, ownerId: string) {
    await db.insert(boards).values({ id, strokes: [], ownerId, collab: false });
  }

  async function setOwner(id: string, ownerId: string) {
    await db.update(boards).set({ ownerId }).where(eq(boards.id, id));
  }

  async function setCollab(id: string, collab: boolean) {
    await db.update(boards).set({ collab }).where(eq(boards.id, id));
  }

  async function reconstruct(id: string, connection: PgDatabase<T>) {
    const [board] = await connection.select().from(boards).where(eq(boards.id, id));
    if (!board) return null;
    if (board.snapshotVersion === board.version) return board;

    // Bound replay to the observed head. A newer commit between these two
    // reads cannot leak into this version because prior log entries are retained.
    const tail = await connection.select({ version: operations.version, edit: operations.edit })
      .from(operations).where(and(
        eq(operations.boardId, id),
        gt(operations.version, board.snapshotVersion),
        lte(operations.version, board.version),
      )).orderBy(operations.version);
    let version = board.snapshotVersion;
    for (const row of tail) {
      version += 1;
      if (row.version !== version) throw new Error("Board operation sequence has a gap");
      board.strokes = applyEdit(board.strokes, row.edit);
    }
    if (version !== board.version) throw new Error("Board operation history is incomplete");
    return board;
  }

  function readBoard(id: string) {
    return reconstruct(id, db);
  }

  async function commit(id: string, expectedVersion: number, operation: BoardEdit): Promise<number> {
    if (operation.boardId !== id) throw new Error("Operation belongs to another board");
    return db.transaction(async tx => {
      // Compare and advance under the row lock. Any later failure rolls back
      // both this increment and the append, including a duplicate operation ID.
      const [head] = await tx.update(boards).set({ version: expectedVersion + 1 })
        .where(and(eq(boards.id, id), eq(boards.version, expectedVersion)))
        .returning({ version: boards.version, snapshotVersion: boards.snapshotVersion });
      if (!head) throw new VersionConflictError("Board version changed");

      const [inserted] = await tx.insert(operations).values({
        boardId: id, version: head.version, operationId: operation.operationId, edit: operation,
      }).onConflictDoNothing({ target: [operations.boardId, operations.operationId] })
        .returning({ version: operations.version });
      if (!inserted) throw new DuplicateOperationError("Operation already committed");

      if (head.version - head.snapshotVersion >= snapshotInterval) {
        const state = await reconstruct(id, tx);
        if (!state) throw new Error("Could not reconstruct board for snapshot");
        await tx.update(boards).set({ strokes: state.strokes, snapshotVersion: head.version })
          .where(eq(boards.id, id));
      }
      return head.version;
    });
  }

  // For seeding new benchmark boards only. Never overwrite a committed log.
  async function writeStrokes(id: string, strokes: Stroke[]) {
    const [seeded] = await db.update(boards).set({ strokes })
      .where(and(eq(boards.id, id), eq(boards.version, 0))).returning({ id: boards.id });
    if (!seeded) throw new VersionConflictError("Only a new board can be seeded");
  }

  return { ensureBoardsTable, insertBoard, setOwner, setCollab, readBoard, writeStrokes, commit };
}
