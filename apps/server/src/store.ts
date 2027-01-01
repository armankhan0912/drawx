import { eq, sql } from "drizzle-orm";
import { boolean, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Stroke } from "@drawx/protocol";

export const boards = pgTable("boards", {
  id: text("id").primaryKey(),
  strokes: jsonb("strokes").$type<Stroke[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  ownerId: text("owner_id"),
  collab: boolean("collab").notNull().default(false),
});

export type BoardStore = ReturnType<typeof createBoardStore>;

export function createBoardStore<T extends PgQueryResultHKT>(db: PgDatabase<T>) {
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

  async function readBoard(id: string) {
    const rows = await db.select().from(boards).where(eq(boards.id, id));
    return rows[0] ?? null;
  }

  async function writeStrokes(id: string, strokes: Stroke[]) {
    await db.update(boards).set({ strokes }).where(eq(boards.id, id));
  }

  return { ensureBoardsTable, insertBoard, setOwner, setCollab, readBoard, writeStrokes };
}
