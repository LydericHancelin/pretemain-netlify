import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { comments, exchanges, itemEvents, itemPhotos, items, users } from "../db/schema.js";
import {
  AppError,
  assertMember,
  assertNoOpenExchange,
  canViewItem,
  commentMatchesSharing,
  isParty,
  itemNotFound,
  lockOwnedItem,
  lockVisibleItem,
  recordEvent,
  transaction,
} from "./core.js";

type NewItem = typeof items.$inferInsert;
export type ItemInput = Pick<NewItem, "name" | "category" | "condition"> &
  Partial<Pick<NewItem, "description" | "size" | "recommendedAge" | "season">>;

/** Copie explicite : l'appelant ne peut pas modifier le propriétaire ou le cercle par ce biais. */
function sheetFields(input: Partial<ItemInput>) {
  return {
    name: input.name?.trim(),
    category: input.category,
    condition: input.condition,
    description: input.description?.trim(),
    season: input.season,
    size: input.size === undefined ? undefined : input.size?.trim() || null,
    recommendedAge: input.recommendedAge === undefined ? undefined : input.recommendedAge?.trim() || null,
  };
}

export async function createItem(db: Db, actorId: string, input: ItemInput) {
  return transaction(db, async (tx) => {
    const [item] = await tx
      .insert(items)
      .values({ ...(sheetFields(input) as ItemInput), ownerId: actorId })
      .returning();
    await recordEvent(tx, "item_created", item.id, actorId);
    return item;
  });
}

export async function updateItem(db: Db, actorId: string, itemId: string, input: Partial<ItemInput>) {
  return transaction(db, async (tx) => {
    await lockOwnedItem(tx, actorId, itemId);
    const [item] = await tx
      .update(items)
      .set({ ...sheetFields(input), updatedAt: sql`now()` })
      .where(eq(items.id, itemId))
      .returning();
    await recordEvent(tx, "item_updated", itemId, actorId);
    return item;
  });
}

/** Partage l'objet dans un cercle, ou le rend privé avec `null`. */
export async function setItemCircle(db: Db, actorId: string, itemId: string, circleId: string | null) {
  return transaction(db, async (tx) => {
    const item = await lockOwnedItem(tx, actorId, itemId);
    if (item.circleId === circleId) return item;
    await assertNoOpenExchange(tx, itemId);
    if (circleId) await assertMember(tx, actorId, circleId);
    const [updated] = await tx
      .update(items)
      .set({ circleId, updatedAt: sql`now()` })
      .where(eq(items.id, itemId))
      .returning();
    if (item.circleId) await recordEvent(tx, "item_unshared", itemId, actorId);
    if (circleId) await recordEvent(tx, "item_shared", itemId, actorId);
    return updated;
  });
}

export async function archiveItem(db: Db, actorId: string, itemId: string) {
  return transaction(db, async (tx) => {
    await lockOwnedItem(tx, actorId, itemId);
    await assertNoOpenExchange(tx, itemId);
    const [item] = await tx
      .update(items)
      .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(items.id, itemId))
      .returning();
    await recordEvent(tx, "item_archived", itemId, actorId);
    return item;
  });
}

export async function getItem(db: Db, actorId: string, itemId: string) {
  return transaction(db, async (tx) => {
    const [item] = await tx
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), canViewItem(tx, actorId)));
    if (!item) throw itemNotFound();
    const photos = await tx
      .select()
      .from(itemPhotos)
      .where(eq(itemPhotos.itemId, itemId))
      .orderBy(asc(itemPhotos.position));
    return { ...item, photos };
  });
}

export async function listMyItems(db: Db, actorId: string) {
  return db.select().from(items).where(eq(items.ownerId, actorId)).orderBy(desc(items.createdAt));
}

export async function listCircleItems(db: Db, actorId: string, circleId: string) {
  return transaction(db, async (tx) => {
    await assertMember(tx, actorId, circleId);
    return tx
      .select()
      .from(items)
      .where(and(eq(items.circleId, circleId), isNull(items.archivedAt)))
      .orderBy(desc(items.createdAt));
  });
}

/** Le fichier est déjà dans le stockage d'objets ; seule sa clé est enregistrée ici. */
export async function addPhoto(
  db: Db,
  actorId: string,
  itemId: string,
  input: { storageKey: string; altText?: string },
) {
  return transaction(db, async (tx) => {
    await lockOwnedItem(tx, actorId, itemId);
    const [photo] = await tx
      .insert(itemPhotos)
      .values({
        itemId,
        storageKey: input.storageKey,
        altText: input.altText?.trim(),
        position: sql`(select coalesce(max(p.position) + 1, 0) from item_photos p where p.item_id = ${itemId})`,
      })
      .returning();
    await recordEvent(tx, "item_updated", itemId, actorId);
    return photo;
  });
}

/** `photoIds` contient toutes les photos de l'objet, dans l'ordre voulu. */
export async function reorderPhotos(db: Db, actorId: string, itemId: string, photoIds: string[]) {
  return transaction(db, async (tx) => {
    await lockOwnedItem(tx, actorId, itemId);
    const photos = await tx.select().from(itemPhotos).where(eq(itemPhotos.itemId, itemId));
    const requested = new Set(photoIds);
    if (
      requested.size !== photoIds.length ||
      photos.length !== photoIds.length ||
      !photos.every((photo) => requested.has(photo.id))
    ) {
      throw new AppError("invalid", "La liste des photos est incomplète ou incorrecte.");
    }
    // Les nouvelles positions partent au-dessus des anciennes : aucune collision pendant la mise à jour.
    const start = Math.max(-1, ...photos.map((photo) => photo.position)) + 1;
    for (const [index, id] of photoIds.entries()) {
      await tx.update(itemPhotos).set({ position: start + index }).where(eq(itemPhotos.id, id));
    }
    await recordEvent(tx, "item_updated", itemId, actorId);
  });
}

/** Renvoie la clé du fichier que l'appelant doit effacer du stockage. */
export async function removePhoto(db: Db, actorId: string, itemId: string, photoId: string) {
  return transaction(db, async (tx) => {
    await lockOwnedItem(tx, actorId, itemId);
    const [photo] = await tx
      .delete(itemPhotos)
      .where(and(eq(itemPhotos.id, photoId), eq(itemPhotos.itemId, itemId)))
      .returning();
    if (!photo) throw new AppError("not_found", "Photo introuvable.");
    await recordEvent(tx, "item_updated", itemId, actorId);
    return { photoKeyToDelete: photo.storageKey };
  });
}

export async function addComment(db: Db, actorId: string, itemId: string, content: string) {
  return transaction(db, async (tx) => {
    const item = await lockVisibleItem(tx, actorId, itemId);
    const [comment] = await tx
      .insert(comments)
      .values({ itemId, circleId: item.circleId, authorId: actorId, content: content.trim() })
      .returning();
    return comment;
  });
}

export async function listComments(db: Db, actorId: string, itemId: string) {
  return transaction(db, async (tx) => {
    const [item] = await tx
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.id, itemId), canViewItem(tx, actorId)));
    if (!item) throw itemNotFound();
    return tx
      .select({
        id: comments.id,
        authorId: comments.authorId,
        author: users.username,
        content: comments.content,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .innerJoin(items, eq(items.id, comments.itemId))
      .innerJoin(users, eq(users.id, comments.authorId))
      .where(and(eq(comments.itemId, itemId), commentMatchesSharing, canViewItem(tx, actorId)))
      .orderBy(asc(comments.createdAt));
  });
}

/**
 * Le propriétaire actuel voit la vie de l'objet ; un échange n'est visible que
 * par les deux personnes concernées, même après un don.
 */
export async function listItemHistory(db: Db, actorId: string, itemId: string) {
  return db
    .select({
      id: itemEvents.id,
      type: itemEvents.type,
      itemId: itemEvents.itemId,
      actorId: itemEvents.actorId,
      exchangeId: itemEvents.exchangeId,
      createdAt: itemEvents.createdAt,
    })
    .from(itemEvents)
    .innerJoin(items, eq(items.id, itemEvents.itemId))
    .where(
      and(
        eq(itemEvents.itemId, itemId),
        or(
          and(isNull(itemEvents.exchangeId), eq(items.ownerId, actorId)),
          inArray(itemEvents.exchangeId, db.select({ id: exchanges.id }).from(exchanges).where(isParty(actorId))),
        ),
      ),
    )
    .orderBy(asc(itemEvents.createdAt));
}
