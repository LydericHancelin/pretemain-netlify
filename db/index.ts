import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/netlify-db";

/** Type commun à Netlify Database et aux bases utilisées par les tests. */
export type Db = PgAsyncDatabase<PgQueryResultHKT>;

let instance: Db | undefined;

/** Connexion créée à la première utilisation ; Netlify fournit la configuration. */
export function getDb(): Db {
  return (instance ??= drizzle() as unknown as Db);
}
