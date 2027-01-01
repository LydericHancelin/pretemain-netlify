import { and, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { circleMembers, comments, exchanges, itemEvents, items } from "../db/schema.js";

export type AppErrorCode = "invalid" | "unauthenticated" | "not_found" | "forbidden" | "conflict";

export class AppError extends Error {
  constructor(
    readonly code: AppErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Même réponse pour un objet inexistant et un objet inaccessible : son existence n'est pas révélée. */
export const itemNotFound = () => new AppError("not_found", "Objet introuvable.");

function sqlState(error: unknown): string | undefined {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
  }
}

function translate(error: unknown): unknown {
  if (error instanceof AppError) return error;
  switch (sqlState(error)) {
    case "23505":
      return new AppError("conflict", "Cette opération entre en conflit avec une donnée existante.");
    case "23503":
      return new AppError("not_found", "Un élément associé n'existe pas ou plus.");
    case "23502":
    case "23514":
    case "22P02":
    case "22007":
    case "22008":
      return new AppError("invalid", "Données invalides.");
    default:
      return error;
  }
}

/** Exécute une transaction SQL, relancée si PostgreSQL l'interrompt pour un interblocage. */
export async function transaction<T>(db: Db, work: (tx: Db) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction((tx) => work(tx as unknown as Db));
    } catch (error) {
      if (attempt < 3 && ["40P01", "40001"].includes(sqlState(error) ?? "")) continue;
      throw translate(error);
    }
  }
}

export const isOpen = inArray(exchanges.status, ["pending", "active"]);
export const isParty = (userId: string) => or(eq(exchanges.ownerId, userId), eq(exchanges.recipientId, userId));

/**
 * Règle de lecture unique : propriétaire, membre du cercle de l'objet,
 * ou partie à une proposition ou un prêt en cours. Archivé : propriétaire seul.
 */
export function canViewItem(tx: Db, userId: string) {
  return or(
    eq(items.ownerId, userId),
    and(
      isNull(items.archivedAt),
      or(
        exists(
          tx
            .select({ one: sql`1` })
            .from(circleMembers)
            .where(and(eq(circleMembers.circleId, items.circleId), eq(circleMembers.userId, userId))),
        ),
        exists(
          tx
            .select({ one: sql`1` })
            .from(exchanges)
            .where(and(eq(exchanges.itemId, items.id), isOpen, isParty(userId))),
        ),
      ),
    ),
  );
}

/** Les commentaires d'un ancien cercle restent masqués après un changement de partage. */
export const commentMatchesSharing = sql`${comments.circleId} is not distinct from ${items.circleId}`;

/**
 * Verrouille un objet visible. Toute opération qui modifie un objet, son partage
 * ou ses échanges prend ce verrou, ce qui les sérialise objet par objet.
 */
export async function lockVisibleItem(tx: Db, userId: string, itemId: string) {
  const [locked] = await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId)).for("update");
  if (!locked) throw itemNotFound();
  // Requête séparée : les droits sont évalués après l'obtention du verrou.
  const [item] = await tx
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), canViewItem(tx, userId)));
  if (!item) throw itemNotFound();
  return item;
}

export async function lockOwnedItem(tx: Db, userId: string, itemId: string) {
  const item = await lockVisibleItem(tx, userId, itemId);
  if (item.ownerId !== userId) {
    throw new AppError("forbidden", "Seul le propriétaire actuel peut effectuer cette action.");
  }
  if (item.archivedAt) throw new AppError("conflict", "Cet objet est archivé.");
  return item;
}

export const openExchanges = (tx: Db, itemId: string) =>
  tx
    .select()
    .from(exchanges)
    .where(and(eq(exchanges.itemId, itemId), isOpen));

export async function assertNoOpenExchange(tx: Db, itemId: string) {
  if ((await openExchanges(tx, itemId)).length > 0) {
    throw new AppError("conflict", "Un prêt ou une proposition est en cours pour cet objet.");
  }
}

export async function assertMember(tx: Db, userId: string, circleId: string) {
  const [membership] = await tx
    .select()
    .from(circleMembers)
    .where(and(eq(circleMembers.circleId, circleId), eq(circleMembers.userId, userId)));
  if (!membership) throw new AppError("not_found", "Cercle introuvable.");
  return membership;
}

export async function recordEvent(
  tx: Db,
  type: (typeof itemEvents.$inferInsert)["type"],
  itemId: string,
  actorId: string,
  exchangeId?: string,
) {
  await tx.insert(itemEvents).values({ type, itemId, actorId, exchangeId });
}
