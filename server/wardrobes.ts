/**
 * Garde-robes ouvertes : toute personne connectée consulte tous les objets,
 * seul le propriétaire les modifie.
 *
 * La règle de lecture de cette version est `isListed`, et elle n'existe qu'ici.
 * Pour revenir aux cercles, c'est elle qu'il faut remplacer par `canViewItem` (core.ts).
 */
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNull, notInArray, sql, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../db/index.js";
import { exchanges, itemPhotos, items, users } from "../db/schema.js";
import { AppError, assertNoOpenExchange, isOpen, itemNotFound, lockOwnedItem, transaction } from "./core.js";
import { archiveItem, createItem, updateItem, type ItemInput } from "./items.js";
import { imageType, type PhotoStore } from "./photos.js";

export const PAGE_SIZE = 24;
export const MAX_PHOTOS = 5;
/** 5 photos de cette taille tiennent dans la limite de 6 Mo par requête des fonctions Netlify. */
export const MAX_PHOTO_BYTES = 800_000;

const isListed = isNull(items.archivedAt);

/** Prêt en attente ou en cours : un index unique garantit qu'il y en a au plus un par objet. */
const openLoan = and(eq(exchanges.itemId, items.id), eq(exchanges.type, "loan"), isOpen);
const borrower = alias(users, "borrower");
const isOnLoan = sql`exists (select 1 from ${exchanges} where ${exchanges.itemId} = ${items.id} and ${exchanges.type} = 'loan' and ${exchanges.status} = 'active')`;
const isBorrowable = sql<boolean>`(${items.isAvailable} and not ${isOnLoan})`;

const columns = {
  id: items.id,
  name: items.name,
  category: items.category,
  size: items.size,
  recommendedAge: items.recommendedAge,
  condition: items.condition,
  description: items.description,
  isAvailable: items.isAvailable,
  ownerId: users.id,
  owner: users.username,
  loanStatus: exchanges.status,
  // L'emprunteur n'est montré qu'une fois le prêt accepté : une demande en attente reste entre les deux personnes.
  borrower: sql<string | null>`case when ${exchanges.status} = 'active' then ${borrower.username} end`,
};

export type ItemFilters = {
  ownerId?: string;
  search?: string;
  category?: ItemInput["category"];
  recommendedAge?: ItemInput["recommendedAge"];
  condition?: ItemInput["condition"];
  size?: string;
  isAvailable?: boolean;
  page?: number;
};

/** Recherche sans tenir compte des accents ni de la casse. */
const fold = (text: SQLWrapper) =>
  sql`lower(translate(${text}, 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝŸ', 'aaaaaaceeeeiiiinooooouuuuyyaaaaaaceeeeiiiinooooouuuuyy'))`;
const foldWord = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\\%_]/g, "\\$&");

export async function listItems(db: Db, filters: ItemFilters) {
  const searchable = fold(sql`concat_ws(' ', ${items.name}, ${items.description}, ${items.size}, ${users.username})`);
  const words = filters.search?.split(/\s+/).filter(Boolean).slice(0, 10) ?? [];
  const where = and(
    isListed,
    filters.ownerId ? eq(items.ownerId, filters.ownerId) : undefined,
    filters.category ? eq(items.category, filters.category) : undefined,
    filters.recommendedAge ? eq(items.recommendedAge, filters.recommendedAge) : undefined,
    filters.condition ? eq(items.condition, filters.condition) : undefined,
    filters.size ? sql`lower(${items.size}) = lower(${filters.size})` : undefined,
    filters.isAvailable === undefined ? undefined : sql`${isBorrowable} = ${filters.isAvailable}`,
    ...words.map((word) => sql`${searchable} like ${`%${foldWord(word)}%`}`),
  );
  const [{ total }] = await db
    .select({ total: count() })
    .from(items)
    .innerJoin(users, eq(users.id, items.ownerId))
    .where(where);
  const rows = await db
    .select(columns)
    .from(items)
    .innerJoin(users, eq(users.id, items.ownerId))
    .leftJoin(exchanges, openLoan)
    .leftJoin(borrower, eq(borrower.id, exchanges.recipientId))
    .where(where)
    .orderBy(desc(items.createdAt), asc(items.id))
    .limit(PAGE_SIZE)
    .offset((filters.page ?? 0) * PAGE_SIZE);
  return { total, pageSize: PAGE_SIZE, items: await withPhotos(db, rows) };
}

async function withPhotos<T extends { id: string }>(db: Db, rows: T[]) {
  const photos = rows.length
    ? await db
        .select({ id: itemPhotos.id, itemId: itemPhotos.itemId })
        .from(itemPhotos)
        .where(inArray(itemPhotos.itemId, rows.map((row) => row.id)))
        .orderBy(asc(itemPhotos.position))
    : [];
  return rows.map((row) => ({
    ...row,
    photos: photos.filter((photo) => photo.itemId === row.id).map((photo) => photo.id),
  }));
}

export async function getListedItem(db: Db, itemId: string) {
  const rows = await db
    .select(columns)
    .from(items)
    .innerJoin(users, eq(users.id, items.ownerId))
    .leftJoin(exchanges, openLoan)
    .leftJoin(borrower, eq(borrower.id, exchanges.recipientId))
    .where(and(eq(items.id, itemId), isListed));
  if (!rows[0]) throw itemNotFound();
  return (await withPhotos(db, rows))[0];
}

/** Tailles réellement utilisées, pour proposer un filtre utile. */
export async function listSizes(db: Db) {
  const rows = await db
    .select({ size: sql<string>`min(${items.size})` })
    .from(items)
    .where(isListed)
    .groupBy(sql`lower(${items.size})`);
  return rows.map((row) => row.size).sort((a, b) => a.localeCompare(b, "fr", { numeric: true }));
}

export async function listWardrobes(db: Db) {
  return db
    .select({
      id: users.id,
      username: users.username,
      itemCount: count(items.id),
      availableCount: sql<number>`count(${items.id}) filter (where ${isBorrowable})`.mapWith(Number),
    })
    .from(users)
    .leftJoin(items, and(eq(items.ownerId, users.id), isListed))
    .groupBy(users.id)
    .orderBy(asc(sql`lower(${users.username})`));
}

/** L'objet est visible de tous : un refus explicite vaut mieux ici qu'un « introuvable ». */
async function assertOwner(db: Db, actorId: string, itemId: string) {
  if ((await getListedItem(db, itemId)).ownerId !== actorId) {
    throw new AppError("forbidden", "Seul le propriétaire peut modifier ou supprimer cet objet.");
  }
}

/** Un nettoyage de fichier raté ne doit pas annuler une opération déjà enregistrée en base. */
export async function removeFiles(store: PhotoStore, keys: string[]) {
  const results = await Promise.allSettled(keys.map((key) => store.remove(key)));
  for (const result of results) {
    if (result.status === "rejected") console.error("Photo non effacée du stockage :", result.reason);
  }
}

export type PhotoChanges = {
  /** Photos existantes à garder, dans l'ordre voulu. Les autres sont supprimées. */
  keep: string[];
  /** Nouvelles photos, placées après celles conservées. */
  added: ArrayBuffer[];
};

/** Crée (`itemId` nul) ou modifie une fiche et ses photos en une seule opération. */
export async function saveItem(
  db: Db,
  store: PhotoStore,
  actorId: string,
  itemId: string | null,
  sheet: ItemInput,
  { keep, added }: PhotoChanges,
) {
  const photoCount = new Set(keep).size + added.length;
  if (photoCount < 1) throw new AppError("invalid", "Ajoutez au moins une photo.");
  if (photoCount > MAX_PHOTOS) throw new AppError("invalid", `Un objet peut avoir ${MAX_PHOTOS} photos au maximum.`);
  for (const data of added) {
    if (data.byteLength > MAX_PHOTO_BYTES) throw new AppError("invalid", "Une photo est trop lourde.");
    if (!imageType(data)) throw new AppError("invalid", "Les photos doivent être au format JPEG, PNG ou WebP.");
  }
  if (itemId) await assertOwner(db, actorId, itemId);

  // Les fichiers sont écrits d'abord : la base ne référence jamais une photo absente.
  const files = added.map((data) => ({ key: `items/${randomUUID()}`, data }));
  let saved: { id: string; removed: string[] };
  try {
    await Promise.all(files.map(({ key, data }) => store.put(key, data)));
    saved = await transaction(db, async (tx) => {
      // updateItem verrouille l'objet et revérifie la propriété.
      const item = itemId ? await updateItem(tx, actorId, itemId, sheet) : await createItem(tx, actorId, sheet);
      const current = await tx.select().from(itemPhotos).where(eq(itemPhotos.itemId, item.id));
      if (!keep.every((id) => current.some((photo) => photo.id === id))) {
        throw new AppError("conflict", "Les photos de cet objet ont changé entre-temps. Rechargez la page.");
      }
      const removed = await tx
        .delete(itemPhotos)
        .where(and(eq(itemPhotos.itemId, item.id), keep.length ? notInArray(itemPhotos.id, keep) : undefined))
        .returning({ key: itemPhotos.storageKey });
      // Positions au-dessus des anciennes : aucune collision pendant la mise à jour.
      let position = Math.max(-1, ...current.map((photo) => photo.position)) + 1;
      for (const id of keep) {
        await tx.update(itemPhotos).set({ position: position++ }).where(eq(itemPhotos.id, id));
      }
      if (files.length) {
        await tx
          .insert(itemPhotos)
          .values(files.map(({ key }) => ({ itemId: item.id, storageKey: key, position: position++ })));
      }
      return { id: item.id, removed: removed.map((photo) => photo.key) };
    });
  } catch (error) {
    await removeFiles(store, files.map((file) => file.key));
    throw error;
  }
  await removeFiles(store, saved.removed);
  return getListedItem(db, saved.id);
}

export async function setAvailability(db: Db, actorId: string, itemId: string, isAvailable: boolean) {
  await assertOwner(db, actorId, itemId);
  await updateItem(db, actorId, itemId, { isAvailable });
  return getListedItem(db, itemId);
}

/** Efface l'objet et ses photos. S'il a un historique de prêts, seul son nom est conservé, archivé. */
export async function deleteItem(db: Db, store: PhotoStore, actorId: string, itemId: string) {
  await assertOwner(db, actorId, itemId);
  const keys = await transaction(db, async (tx) => {
    await lockOwnedItem(tx, actorId, itemId);
    await assertNoOpenExchange(tx, itemId);
    const [past] = await tx.select({ id: exchanges.id }).from(exchanges).where(eq(exchanges.itemId, itemId)).limit(1);
    const photos = await tx
      .delete(itemPhotos)
      .where(eq(itemPhotos.itemId, itemId))
      .returning({ key: itemPhotos.storageKey });
    if (past) {
      await updateItem(tx, actorId, itemId, { description: "" });
      await archiveItem(tx, actorId, itemId);
    } else {
      await tx.delete(items).where(eq(items.id, itemId));
    }
    return photos.map((photo) => photo.key);
  });
  await removeFiles(store, keys);
}

/** Clé de stockage d'une photo, si son objet est visible. */
export async function findPhotoKey(db: Db, photoId: string) {
  const [photo] = await db
    .select({ key: itemPhotos.storageKey })
    .from(itemPhotos)
    .innerJoin(items, eq(items.id, itemPhotos.itemId))
    .where(and(eq(itemPhotos.id, photoId), isListed));
  if (!photo) throw new AppError("not_found", "Photo introuvable.");
  return photo.key;
}
