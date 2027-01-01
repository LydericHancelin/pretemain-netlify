import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../db/index.js";
import { exchanges, itemEvents, users } from "../db/schema.js";
import { isParty } from "./core.js";

const owner = alias(users, "owner");
const borrower = alias(users, "borrower");

/** Prêts en attente, en cours et passés de la personne. Un compte supprimé apparaît sans pseudonyme. */
export async function listLoans(db: Db, userId: string) {
  return db
    .select({
      id: exchanges.id,
      itemId: exchanges.itemId,
      itemName: exchanges.itemName,
      status: exchanges.status,
      initiatorId: exchanges.initiatorId,
      ownerId: exchanges.ownerId,
      owner: owner.username,
      borrowerId: exchanges.recipientId,
      borrower: borrower.username,
      proposedAt: exchanges.proposedAt,
      respondedAt: exchanges.respondedAt,
      startedAt: exchanges.startedAt,
      endedAt: exchanges.endedAt,
      /** Retirée par la personne qui l'avait faite, et non refusée par l'autre. */
      withdrawn: sql<boolean>`exists (select 1 from ${itemEvents} where ${itemEvents.exchangeId} = ${exchanges.id} and ${itemEvents.type} = 'loan_declined' and ${itemEvents.actorId} = ${exchanges.initiatorId})`,
    })
    .from(exchanges)
    .leftJoin(owner, eq(owner.id, exchanges.ownerId))
    .leftJoin(borrower, eq(borrower.id, exchanges.recipientId))
    .where(and(eq(exchanges.type, "loan"), isParty(userId)))
    .orderBy(desc(exchanges.proposedAt));
}
