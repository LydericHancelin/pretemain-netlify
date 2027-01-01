import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { circleMembers, exchanges, items } from "../db/schema.js";
import {
  AppError,
  isParty,
  itemNotFound,
  lockVisibleItem,
  openExchanges,
  recordEvent,
  transaction,
} from "./core.js";

export type ProposalInput = {
  itemId: string;
  type: "loan" | "gift";
  /** Obligatoire si le propriétaire propose ; ignoré si une autre personne demande l'objet pour elle-même. */
  recipientId?: string;
  /** AAAA-MM-JJ, prêts uniquement. */
  dueDate?: string;
  note?: string;
};

/**
 * `reach` : « circles » réserve l'échange aux membres d'un cercle commun ;
 * « everyone » suit la règle des garde-robes ouvertes, où tout le monde voit tout.
 */
export async function proposeExchange(
  db: Db,
  actorId: string,
  input: ProposalInput,
  reach: "circles" | "everyone" = "circles",
) {
  return transaction(db, async (tx) => {
    const item =
      reach === "circles"
        ? await lockVisibleItem(tx, actorId, input.itemId)
        : await lockListedItem(tx, input.itemId);
    if (item.archivedAt || !item.ownerId) throw new AppError("conflict", "Cet objet est archivé.");

    const recipientId = item.ownerId === actorId ? input.recipientId : actorId;
    if (!recipientId || recipientId === item.ownerId) {
      throw new AppError("invalid", "Le destinataire doit être une autre personne que le propriétaire.");
    }
    if (input.dueDate && (input.type !== "loan" || input.dueDate < new Date().toISOString().slice(0, 10))) {
      throw new AppError("invalid", "La date de retour prévue est invalide.");
    }

    const open = await openExchanges(tx, item.id);
    if (open.some((exchange) => exchange.status === "pending")) {
      throw new AppError("conflict", "Une proposition est déjà en attente pour cet objet.");
    }
    const loan = open.find((exchange) => exchange.status === "active");
    if (loan && input.type === "loan") throw new AppError("conflict", "Cet objet est déjà prêté.");
    if (loan && loan.recipientId !== recipientId) {
      throw new AppError("conflict", "Un objet prêté ne peut être donné qu'à la personne qui l'emprunte.");
    }
    if (actorId !== item.ownerId && !item.isAvailable) {
      throw new AppError("conflict", "Cet objet est indisponible.");
    }
    if (!loan && reach === "circles") await assertReachable(tx, item, recipientId);

    const [exchange] = await tx
      .insert(exchanges)
      .values({
        itemId: item.id,
        itemName: item.name,
        type: input.type,
        initiatorId: actorId,
        ownerId: item.ownerId,
        recipientId,
        dueDate: input.dueDate || null,
        note: input.note?.trim() || null,
      })
      .returning();
    await recordEvent(tx, `${input.type}_proposed`, item.id, actorId, exchange.id);
    return exchange;
  });
}

async function lockListedItem(tx: Db, itemId: string) {
  const [item] = await tx
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), isNull(items.archivedAt)))
    .for("update");
  if (!item) throw itemNotFound();
  return item;
}

/** Objet partagé : membre de son cercle. Objet privé : au moins un cercle commun avec le propriétaire. */
async function assertReachable(tx: Db, item: typeof items.$inferSelect, recipientId: string) {
  const allowed = item.circleId
    ? eq(circleMembers.circleId, item.circleId)
    : inArray(
        circleMembers.circleId,
        tx
          .select({ id: circleMembers.circleId })
          .from(circleMembers)
          .where(eq(circleMembers.userId, item.ownerId!)),
      );
  const [membership] = await tx
    .select({ circleId: circleMembers.circleId })
    .from(circleMembers)
    .where(and(eq(circleMembers.userId, recipientId), allowed))
    .limit(1);
  if (!membership) throw new AppError("not_found", "Cette personne n'est pas dans votre cercle.");
}

/** Verrouille l'objet, puis relit l'échange : l'état vérifié ne peut plus changer avant la fin de la transaction. */
async function lockExchange(tx: Db, actorId: string, exchangeId: string) {
  const mine = and(eq(exchanges.id, exchangeId), isParty(actorId));
  const notFound = () => new AppError("not_found", "Échange introuvable.");
  const [found] = await tx.select({ itemId: exchanges.itemId }).from(exchanges).where(mine);
  if (!found) throw notFound();
  const [item] = await tx.select().from(items).where(eq(items.id, found.itemId)).for("update");
  const [exchange] = await tx.select().from(exchanges).where(mine).for("update");
  if (!item || !exchange) throw notFound();
  return { item, exchange };
}

export async function acceptExchange(db: Db, actorId: string, exchangeId: string) {
  return transaction(db, async (tx) => {
    const { item, exchange } = await lockExchange(tx, actorId, exchangeId);
    if (exchange.status !== "pending" || exchange.ownerId !== item.ownerId) {
      throw new AppError("conflict", "Cette proposition n'est plus en attente.");
    }
    if (exchange.initiatorId === actorId) {
      throw new AppError("forbidden", "L'autre personne doit accepter la proposition.");
    }

    // Heure lue après l'obtention du verrou : now() daterait du début de la transaction.
    const now = sql`statement_timestamp()`;
    const isGift = exchange.type === "gift";
    if (isGift) {
      await tx
        .update(exchanges)
        .set({ status: "completed", endedAt: now })
        .where(
          and(
            eq(exchanges.itemId, item.id),
            eq(exchanges.type, "loan"),
            eq(exchanges.status, "active"),
            eq(exchanges.recipientId, exchange.recipientId!),
          ),
        );
      // L'objet redevient privé : c'est à son nouveau propriétaire de décider de le partager.
      await tx
        .update(items)
        .set({ ownerId: exchange.recipientId, circleId: null, updatedAt: now })
        .where(eq(items.id, item.id));
    }
    const [updated] = await tx
      .update(exchanges)
      .set({
        status: isGift ? "completed" : "active",
        respondedAt: now,
        startedAt: now,
        endedAt: isGift ? now : null,
      })
      .where(eq(exchanges.id, exchange.id))
      .returning();
    await recordEvent(tx, `${exchange.type}_accepted`, item.id, actorId, exchange.id);
    if (isGift && item.circleId) await recordEvent(tx, "item_unshared", item.id, actorId);
    return updated;
  });
}

/** Refus par l'autre personne, ou retrait de la proposition par son initiateur. */
export async function declineExchange(db: Db, actorId: string, exchangeId: string) {
  return transaction(db, async (tx) => {
    const { exchange } = await lockExchange(tx, actorId, exchangeId);
    if (exchange.status !== "pending") {
      throw new AppError("conflict", "Cette proposition n'est plus en attente.");
    }
    const [updated] = await tx
      .update(exchanges)
      .set({ status: "declined", respondedAt: sql`statement_timestamp()` })
      .where(eq(exchanges.id, exchange.id))
      .returning();
    await recordEvent(tx, `${exchange.type}_declined`, exchange.itemId, actorId, exchange.id);
    return updated;
  });
}

export async function confirmReturn(db: Db, actorId: string, exchangeId: string) {
  return transaction(db, async (tx) => {
    const { item, exchange } = await lockExchange(tx, actorId, exchangeId);
    if (item.ownerId !== actorId) {
      throw new AppError("forbidden", "Seul le propriétaire actuel peut confirmer le retour.");
    }
    if (exchange.type !== "loan" || exchange.status !== "active") {
      throw new AppError("conflict", "Ce prêt n'est pas en cours.");
    }
    const [updated] = await tx
      .update(exchanges)
      .set({ status: "completed", endedAt: sql`statement_timestamp()` })
      .where(eq(exchanges.id, exchange.id))
      .returning();
    await recordEvent(tx, "loan_returned", item.id, actorId, exchange.id);
    return updated;
  });
}

/** Échanges en cours et passés de l'utilisateur, refus compris. */
export async function listMyExchanges(db: Db, actorId: string) {
  return db.select().from(exchanges).where(isParty(actorId)).orderBy(desc(exchanges.proposedAt));
}
