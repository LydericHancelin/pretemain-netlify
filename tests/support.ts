import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import type { Db } from "../db/index.js";

/** PostgreSQL embarqué (PGlite) par défaut, ou la base vide et jetable indiquée par `url`. Migrations appliquées. */
export async function openTestDb(url?: string): Promise<{ db: Db; close: () => Promise<void> }> {
  let db: Db;
  let close: () => Promise<void>;
  if (url) {
    const client = drizzlePg(url);
    db = client as unknown as Db;
    close = () => client.$client.end();
  } else {
    const client = new PGlite();
    db = drizzlePglite({ client }) as unknown as Db;
    close = () => client.close();
  }
  const root = new URL("../netlify/database/migrations/", import.meta.url);
  for (const name of (await readdir(root)).sort()) {
    const migration = await readFile(new URL(`${name}/migration.sql`, root), "utf8");
    for (const statement of migration.split("--> statement-breakpoint")) await db.execute(sql.raw(statement));
  }
  return { db, close };
}
