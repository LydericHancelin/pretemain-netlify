import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { circleInvitations, circleMembers, circles, users } from "../db/schema.js";
import { AppError, assertMember, transaction } from "./core.js";

const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const hashCode = (code: string) => createHash("sha256").update(code.trim()).digest("hex");

export async function createCircle(db: Db, actorId: string, input: { name: string; description?: string }) {
  return transaction(db, async (tx) => {
    const [circle] = await tx
      .insert(circles)
      .values({ name: input.name.trim(), description: input.description?.trim(), createdBy: actorId })
      .returning();
    await tx.insert(circleMembers).values({ circleId: circle.id, userId: actorId, role: "owner" });
    return circle;
  });
}

export async function listMyCircles(db: Db, actorId: string) {
  return db
    .select({ id: circles.id, name: circles.name, description: circles.description, role: circleMembers.role })
    .from(circleMembers)
    .innerJoin(circles, eq(circles.id, circleMembers.circleId))
    .where(eq(circleMembers.userId, actorId))
    .orderBy(asc(circles.name));
}

export async function listCircleMembers(db: Db, actorId: string, circleId: string) {
  return transaction(db, async (tx) => {
    await assertMember(tx, actorId, circleId);
    return tx
      .select({ id: users.id, username: users.username, role: circleMembers.role })
      .from(circleMembers)
      .innerJoin(users, eq(users.id, circleMembers.userId))
      .where(eq(circleMembers.circleId, circleId))
      .orderBy(asc(users.username));
  });
}

/** Le code en clair n'est renvoyé qu'ici, une seule fois ; seul son hash est conservé. */
export async function createInvitation(db: Db, actorId: string, circleId: string) {
  return transaction(db, async (tx) => {
    const membership = await assertMember(tx, actorId, circleId);
    if (membership.role !== "owner") {
      throw new AppError("forbidden", "Seul un propriétaire du cercle peut inviter.");
    }
    await tx
      .delete(circleInvitations)
      .where(and(eq(circleInvitations.circleId, circleId), lte(circleInvitations.expiresAt, sql`now()`)));
    const code = randomBytes(16).toString("base64url");
    const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_MS);
    await tx
      .insert(circleInvitations)
      .values({ circleId, createdBy: actorId, codeHash: hashCode(code), expiresAt });
    return { code, expiresAt };
  });
}

export async function joinCircle(db: Db, actorId: string, code: string) {
  return transaction(db, async (tx) => {
    // Suppression atomique : deux personnes ne peuvent pas utiliser le même code.
    const [invitation] = await tx
      .delete(circleInvitations)
      .where(and(eq(circleInvitations.codeHash, hashCode(code)), gt(circleInvitations.expiresAt, sql`now()`)))
      .returning();
    if (!invitation) throw new AppError("not_found", "Invitation invalide ou expirée.");
    const [joined] = await tx
      .insert(circleMembers)
      .values({ circleId: invitation.circleId, userId: actorId })
      .onConflictDoNothing()
      .returning();
    // L'erreur annule la transaction : l'invitation reste utilisable par une autre personne.
    if (!joined) throw new AppError("conflict", "Vous êtes déjà membre de ce cercle.");
    return { circleId: invitation.circleId };
  });
}
