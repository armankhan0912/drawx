import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !databaseUrl.includes("neon.tech")) {
  throw new Error(
    "Set DATABASE_URL in apps/server/.env to your Neon connection string. The host should contain neon.tech.",
  );
}

const connectionUrl = new URL(databaseUrl);
connectionUrl.searchParams.delete("channel_binding");

const sql = postgres(connectionUrl.toString(), {
  ssl: "require",
  prepare: !connectionUrl.hostname.includes("-pooler"),
});
export const db = drizzle(sql);
