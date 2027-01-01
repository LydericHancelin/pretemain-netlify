import { and, asc, eq, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { circleMembers, circles, comments, exchanges, itemPhotos, items, users } from "../db/schema.js";
import { AppError, isOpen, isParty, recordEvent, transaction } from "./core.js";
import { hashPassword, verifyPassword } from "./passwords.js";

let decoyHash: Promise<string> | undefined;

export async function registerUser(db: Db, username: string, password: string) {
  if (password.length < 10 || password.length > 128) {
    throw new AppError("invalid", "Le mot de passe doit contenir de 10 à 128 caractères.");
  }
  const name = username.normalize("NFC").trim();
  const length = [...name].length;
  if (length < 3 || length > 40) {
    throw new AppError("invalid", "Le pseudonyme doit contenir de 3 à 40 caractères.");
  }
  if (/[@\p{Cc}]/u.test(name)) {
    throw new AppError("invalid", "Le pseudonyme ne peut pas contenir « @ » : n'utilisez pas votre adresse e-mail.");
  }
  const passwordHash = await hashPassword(password);
  return transaction(db, async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ username: name, passwordHash })
      .onConflictDoNothing()
      .returning({ id: users.id, username: users.username, createdAt: users.createdAt });
    if (!user) throw new AppError("conflict", "Ce pseudonyme est déjà utilisé.");
    return user;
  });
}

/** Renvoie l'utilisateur sans son hash, ou null. La durée ne révèle pas si le pseudonyme existe. */
export async function verifyCredentials(db: Db, username: string, password: string) {
  if (password.length > 128) return null;
  const [user] = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.username})`, sql`lower(${username.normalize("NFC").trim()})`));
  const hash = user?.passwordHash ?? (await (decoyHash ??= hashPassword("decoy")));
  const matches = await verifyPassword(password, hash);
  return matches && user?.passwordHash ? { id: user.id, username: user.username } : null;
}

/**
 * Supprime un compte et ses données personnelles.
 *
 * - Les propositions en attente sont refusées, les prêts actifs terminés.
 * - Les objets sans échange sont effacés ; les autres sont vidés de leur contenu
 *   et archivés pour que l'historique de l'autre personne reste cohérent.
 * - Dans l'historique conservé, les références au compte passent à NULL.
 *
 * Renvoie les clés des photos que l'appelant doit effacer du stockage de fichiers.
 */
export async function deleteAccount(db: Db, userId: string): Promise<{ photoKeysToDelete: string[] }> {
  return transaction(db, async (tx) => {
    // Le compte est verrouillé d'abord : aucun nouvel objet ni échange ne peut plus s'y rattacher.
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if (!user) throw new AppError("not_found", "Compte introuvable.");

    await tx
      .select({ id: items.id })
      .from(items)
      .where(
        or(
          eq(items.ownerId, userId),
          inArray(
            items.id,
            tx.select({ id: exchanges.itemId }).from(exchanges).where(and(isOpen, isParty(userId))),
          ),
        ),
      )
      .orderBy(asc(items.id))
      .for("update");

    const declined = await tx
      .update(exchanges)
      .set({ status: "declined", respondedAt: sql`statement_timestamp()` })
      .where(and(eq(exchanges.status, "pending"), isParty(userId)))
      .returning();
    for (const exchange of declined) {
      await recordEvent(tx, `${exchange.type}_declined`, exchange.itemId, userId, exchange.id);
    }
    await tx
      .update(exchanges)
      .set({ status: "completed", endedAt: sql`statement_timestamp()` })
      .where(and(eq(exchanges.status, "active"), isParty(userId)));

    const owned = tx.select({ id: items.id }).from(items).where(eq(items.ownerId, userId));
    const photos = await tx
      .delete(itemPhotos)
      .where(inArray(itemPhotos.itemId, owned))
      .returning({ key: itemPhotos.storageKey });
    await tx.delete(comments).where(inArray(comments.itemId, owned));
    await tx.update(exchanges).set({ itemName: "Objet supprimé" }).where(inArray(exchanges.itemId, owned));
    await tx.update(exchanges).set({ note: null }).where(eq(exchanges.initiatorId, userId));
    await tx
      .update(items)
      .set({
        ownerId: null,
        circleId: null,
        name: "Objet supprimé",
        description: "",
        size: null,
        recommendedAge: null,
        category: "other",
        condition: "good",
        season: "all_year",
        archivedAt: sql`coalesce(${items.archivedAt}, now())`,
        updatedAt: sql`now()`,
      })
      .where(eq(items.ownerId, userId));

    await handOverCircles(tx, userId);
    await tx.delete(users).where(eq(users.id, userId));

    // Plus personne n'est concerné par ces échanges ni par ces objets.
    await tx.delete(exchanges).where(and(isNull(exchanges.ownerId), isNull(exchanges.recipientId)));
    await tx.delete(items).where(
      and(
        isNull(items.ownerId),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(exchanges)
            .where(eq(exchanges.itemId, items.id)),
        ),
      ),
    );
    return { photoKeysToDelete: photos.map((photo) => photo.key) };
  });
}

/** Le plus ancien membre devient propriétaire ; un cercle sans autre membre est supprimé. */
async function handOverCircles(tx: Db, userId: string) {
  const mine = await tx
    .select({ id: circles.id })
    .from(circles)
    .where(
      inArray(
        circles.id,
        tx.select({ id: circleMembers.circleId }).from(circleMembers).where(eq(circleMembers.userId, userId)),
      ),
    )
    .orderBy(asc(circles.id))
    .for("update");

  for (const { id } of mine) {
    const others = await tx
      .select()
      .from(circleMembers)
      .where(and(eq(circleMembers.circleId, id), ne(circleMembers.userId, userId)))
      .orderBy(asc(circleMembers.joinedAt), asc(circleMembers.userId));
    if (others.length === 0) {
      await tx.delete(circles).where(eq(circles.id, id));
    } else if (!others.some((member) => member.role === "owner")) {
      await tx
        .update(circleMembers)
        .set({ role: "owner" })
        .where(and(eq(circleMembers.circleId, id), eq(circleMembers.userId, others[0].userId)));
    }
  }
}
