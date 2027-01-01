import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";

const LIFETIME_SECONDS = 30 * 24 * 60 * 60;
/** Le préfixe « __Host- » oblige le navigateur à exiger HTTPS et à réserver le cookie à ce domaine. */
const COOKIE = "__Host-pretemain";
const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const sessionCookie = (token: string) => `${COOKIE}=${token}; Max-Age=${LIFETIME_SECONDS}; ${ATTRIBUTES}`;
export const expiredCookie = `${COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

export function readToken(req: Request): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value) return value;
  }
}

/** Le jeton en clair n'existe que dans le cookie du navigateur. */
export async function createSession(db: Db, userId: string) {
  await db.delete(sessions).where(lte(sessions.expiresAt, sql`now()`));
  const token = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + LIFETIME_SECONDS * 1000),
  });
  return token;
}

export async function findSessionUser(db: Db, token: string) {
  const [user] = await db
    .select({ id: users.id, username: users.username })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, sql`now()`)));
  return user;
}

export async function deleteSession(db: Db, token: string) {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}
