import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import type { Db } from "../db/index.js";
import * as s from "../db/schema.js";
import * as circles from "../server/circles.js";
import * as ex from "../server/exchanges.js";
import * as it from "../server/items.js";
import { deleteAccount, registerUser, verifyCredentials } from "../server/users.js";

// Par défaut : PostgreSQL embarqué (PGlite), une seule connexion.
// Avec TEST_DATABASE_URL (base vide et jetable) : vraies requêtes simultanées.
const url = process.env.TEST_DATABASE_URL;
let db: Db;
let close: () => Promise<void>;

before(async () => {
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
});
after(() => close());

const code = (expected: string) => (error: unknown) => {
  assert.equal((error as { code?: string }).code, expected, String(error));
  return true;
};

async function user() {
  const [row] = await db
    .insert(s.users)
    .values({ username: `u-${randomUUID().slice(0, 30)}`, googleSubject: randomUUID() })
    .returning();
  return row.id;
}

async function circleOf(...ids: string[]) {
  const circle = await circles.createCircle(db, ids[0], { name: "Famille" });
  for (const id of ids.slice(1)) {
    const invitation = await circles.createInvitation(db, ids[0], circle.id);
    await circles.joinCircle(db, id, invitation.code);
  }
  return circle.id;
}

async function sharedItem(owner: string, circleId: string | null) {
  const item = await it.createItem(db, owner, { name: "Manteau", category: "clothing", condition: "good" });
  if (circleId) await it.setItemCircle(db, owner, item.id, circleId);
  return item.id;
}

const itemRow = async (id: string) => (await db.select().from(s.items).where(eq(s.items.id, id)))[0];
const exchangeRow = async (id: string) => (await db.select().from(s.exchanges).where(eq(s.exchanges.id, id)))[0];

test("comptes : hash, unicité sans casse, format du pseudonyme", async () => {
  const created = await registerUser(db, "Marine", "un mot de passe");
  assert.equal("passwordHash" in created, false);
  const [row] = await db.select().from(s.users).where(eq(s.users.id, created.id));
  assert.match(row.passwordHash!, /^scrypt\$/);
  assert.equal((await verifyCredentials(db, "marine", "un mot de passe"))?.id, created.id);
  assert.equal(await verifyCredentials(db, "marine", "mauvais mot"), null);
  assert.equal(await verifyCredentials(db, "inconnu", "un mot de passe"), null);
  await assert.rejects(registerUser(db, "MARINE", "un mot de passe"), code("conflict"));
  for (const bad of ["ab", "x".repeat(41), "a@b.fr"]) {
    await assert.rejects(registerUser(db, bad, "un mot de passe"), code("invalid"));
  }
  await assert.rejects(db.insert(s.users).values({ username: "clair", passwordHash: "motdepasse" }));
});

test("invitations : hash seul, usage unique, expiration, réservées au propriétaire", async () => {
  const [a, b, c] = [await user(), await user(), await user()];
  const circle = await circleOf(a, b);
  await assert.rejects(circles.createInvitation(db, b, circle), code("forbidden"));
  await assert.rejects(circles.createInvitation(db, c, circle), code("not_found"));
  const invitation = await circles.createInvitation(db, a, circle);
  const stored = await db.select().from(s.circleInvitations);
  assert.equal(JSON.stringify(stored).includes(invitation.code), false);
  await circles.joinCircle(db, c, invitation.code);
  await assert.rejects(circles.joinCircle(db, await user(), invitation.code), code("not_found"));
  const late = await circles.createInvitation(db, a, circle);
  await db.update(s.circleInvitations).set({
    createdAt: sql`now() - interval '2 days'`,
    expiresAt: sql`now() - interval '1 day'`,
  });
  await assert.rejects(circles.joinCircle(db, await user(), late.code), code("not_found"));
});

test("cloisonnement : un non-membre n'accède à aucune donnée du cercle", async () => {
  const [a, b, outsider] = [await user(), await user(), await user()];
  const circle = await circleOf(a, b);
  const item = await sharedItem(a, circle);
  await it.addComment(db, b, item, "Très joli");
  assert.equal((await it.getItem(db, b, item)).id, item);
  assert.equal((await it.listCircleItems(db, b, circle)).length, 1);
  assert.equal((await it.listComments(db, b, item)).length, 1);
  for (const attempt of [
    () => it.getItem(db, outsider, item),
    () => it.listComments(db, outsider, item),
    () => it.addComment(db, outsider, item, "coucou"),
    () => it.listCircleItems(db, outsider, circle),
    () => circles.listCircleMembers(db, outsider, circle),
    () => ex.proposeExchange(db, outsider, { itemId: item, type: "loan" }),
    () => ex.proposeExchange(db, a, { itemId: item, type: "loan", recipientId: outsider }),
  ]) {
    await assert.rejects(attempt(), code("not_found"));
  }
  assert.deepEqual(await it.listItemHistory(db, outsider, item), []);
});

test("seul le propriétaire modifie la fiche, le partage, les photos et l'archivage", async () => {
  const [a, b] = [await user(), await user()];
  const circle = await circleOf(a, b);
  const item = await sharedItem(a, circle);
  for (const attempt of [
    () => it.updateItem(db, b, item, { name: "Volé" }),
    () => it.setItemCircle(db, b, item, null),
    () => it.archiveItem(db, b, item),
    () => it.addPhoto(db, b, item, { storageKey: "k" }),
  ]) {
    await assert.rejects(attempt(), code("forbidden"));
  }
  await it.updateItem(db, a, item, { name: "Manteau bleu", ownerId: b } as never);
  assert.equal((await itemRow(item)).ownerId, a);
  await assert.rejects(it.setItemCircle(db, a, item, await circleOf(b)), code("not_found"));
  await it.archiveItem(db, a, item);
  await assert.rejects(it.getItem(db, b, item), code("not_found"));
});

test("photos : ordre, réorganisation, suppression, pas d'image en base", async () => {
  const a = await user();
  const item = await sharedItem(a, null);
  const p1 = await it.addPhoto(db, a, item, { storageKey: `${item}/1` });
  const p2 = await it.addPhoto(db, a, item, { storageKey: `${item}/2`, altText: "De dos" });
  await it.reorderPhotos(db, a, item, [p2.id, p1.id]);
  assert.deepEqual((await it.getItem(db, a, item)).photos.map((p) => p.id), [p2.id, p1.id]);
  await assert.rejects(it.reorderPhotos(db, a, item, [p2.id]), code("invalid"));
  await assert.rejects(it.addPhoto(db, a, item, { storageKey: "data:image/png;base64,AA" }), code("invalid"));
  assert.equal((await it.removePhoto(db, a, item, p1.id)).photoKeyToDelete, `${item}/1`);
});

test("les commentaires d'un cercle ne suivent pas l'objet dans un autre cercle", async () => {
  const [a, b, c] = [await user(), await user(), await user()];
  const [first, second] = [await circleOf(a, b), await circleOf(a, c)];
  const item = await sharedItem(a, first);
  await it.addComment(db, b, item, "Entre nous");
  await it.setItemCircle(db, a, item, second);
  assert.deepEqual(await it.listComments(db, c, item), []);
  await it.setItemCircle(db, a, item, first);
  assert.equal((await it.listComments(db, b, item)).length, 1);
});

test("prêt : acceptation par l'autre partie, blocages, retour, historique", async () => {
  const [a, b, c] = [await user(), await user(), await user()];
  const item = await sharedItem(a, await circleOf(a, b, c));
  const refused = await ex.proposeExchange(db, b, { itemId: item, type: "loan" });
  await assert.rejects(ex.acceptExchange(db, b, refused.id), code("forbidden"));
  await assert.rejects(ex.acceptExchange(db, c, refused.id), code("not_found"));
  await assert.rejects(it.setItemCircle(db, a, item, null), code("conflict"));
  await ex.declineExchange(db, a, refused.id);

  const loan = await ex.proposeExchange(db, a, {
    itemId: item,
    type: "loan",
    recipientId: b,
    dueDate: "2999-01-31",
  });
  assert.equal((await ex.acceptExchange(db, b, loan.id)).status, "active");
  await assert.rejects(ex.acceptExchange(db, b, loan.id), code("conflict"));
  await assert.rejects(ex.proposeExchange(db, c, { itemId: item, type: "loan" }), code("conflict"));
  await assert.rejects(ex.proposeExchange(db, c, { itemId: item, type: "gift" }), code("conflict"));
  await assert.rejects(it.setItemCircle(db, a, item, null), code("conflict"));
  await assert.rejects(it.archiveItem(db, a, item), code("conflict"));
  await assert.rejects(ex.confirmReturn(db, b, loan.id), code("forbidden"));
  assert.ok((await ex.confirmReturn(db, a, loan.id)).endedAt);
  await it.setItemCircle(db, a, item, null);

  assert.deepEqual((await it.listItemHistory(db, a, item)).map((e) => e.type), [
    "item_created",
    "item_shared",
    "loan_proposed",
    "loan_declined",
    "loan_proposed",
    "loan_accepted",
    "loan_returned",
    "item_unshared",
  ]);
  assert.deepEqual((await ex.listMyExchanges(db, b)).map((e) => e.status), ["completed", "declined"]);
});

test("don à l'emprunteur : transfert à l'acceptation seulement, prêt clôturé", async () => {
  const [a, b] = [await user(), await user()];
  const item = await sharedItem(a, await circleOf(a, b));
  const loan = await ex.proposeExchange(db, b, { itemId: item, type: "loan" });
  await ex.acceptExchange(db, a, loan.id);
  const gift = await ex.proposeExchange(db, a, { itemId: item, type: "gift", recipientId: b });
  await assert.rejects(ex.proposeExchange(db, b, { itemId: item, type: "gift" }), code("conflict"));
  assert.equal((await itemRow(item)).ownerId, a);
  await ex.acceptExchange(db, b, gift.id);
  const after = await itemRow(item);
  assert.deepEqual([after.ownerId, after.circleId], [b, null]);
  assert.equal((await exchangeRow(loan.id)).status, "completed");
  assert.equal((await exchangeRow(gift.id)).status, "completed");
  await assert.rejects(it.updateItem(db, a, item, { name: "Encore à moi" }), code("not_found"));
  assert.equal((await ex.listMyExchanges(db, a))[0].itemName, "Manteau");
});

test("contraintes SQL : garanties même sans passer par la couche serveur", async () => {
  const [a, b] = [await user(), await user()];
  const circle = await circleOf(a);
  const item = await sharedItem(a, null);
  const row = { itemId: item, itemName: "x", initiatorId: a, ownerId: a, recipientId: b } as const;
  await db.insert(s.exchanges).values([{ ...row, type: "loan" }, { ...row, type: "gift" }]);
  await assert.rejects(db.insert(s.exchanges).values({ ...row, type: "loan" }));
  await assert.rejects(db.insert(s.exchanges).values({ ...row, type: "gift" }));
  await assert.rejects(db.insert(s.exchanges).values({ ...row, type: "gift", recipientId: a }));
  await assert.rejects(db.insert(s.exchanges).values({ ...row, type: "gift", status: "completed" }));
  await assert.rejects(db.delete(s.items).where(eq(s.items.id, item)));
  await assert.rejects(db.update(s.items).set({ ownerId: b, circleId: circle }).where(eq(s.items.id, item)));
});

test("suppression de compte : données effacées, historique de l'autre conservé", async () => {
  const [a, b, c] = [await user(), await user(), await user()];
  const circle = await circleOf(a, b, c);
  const solo = await circleOf(a);
  const lent = await sharedItem(a, circle);
  const unused = await sharedItem(a, solo);
  const borrowed = await sharedItem(b, circle);
  await it.addPhoto(db, a, lent, { storageKey: `${lent}/photo` });
  await it.addComment(db, a, borrowed, "Mon commentaire");
  const loan = await ex.proposeExchange(db, a, { itemId: lent, type: "loan", recipientId: b, note: "privé" });
  await ex.acceptExchange(db, b, loan.id);
  const pending = await ex.proposeExchange(db, a, { itemId: borrowed, type: "loan", note: "privé" });

  assert.deepEqual(await deleteAccount(db, a), { photoKeysToDelete: [`${lent}/photo`] });

  assert.equal(await itemRow(unused), undefined);
  const ghost = await itemRow(lent);
  assert.deepEqual([ghost.ownerId, ghost.circleId, ghost.name], [null, null, "Objet supprimé"]);
  const kept = await exchangeRow(loan.id);
  assert.deepEqual(
    [kept.status, kept.ownerId, kept.initiatorId, kept.recipientId, kept.note, kept.itemName],
    ["completed", null, null, b, null, "Objet supprimé"],
  );
  assert.equal((await exchangeRow(pending.id)).status, "declined");
  assert.deepEqual(await it.listComments(db, b, borrowed), []);
  assert.deepEqual(await circles.listMyCircles(db, a), []);
  assert.equal((await circles.listMyCircles(db, b))[0].role, "owner");
  assert.deepEqual(await db.select().from(s.circles).where(eq(s.circles.id, solo)), []);

  // Une fois les deux parties parties, plus rien ne subsiste de l'échange ni de l'objet.
  await deleteAccount(db, b);
  assert.equal(await exchangeRow(loan.id), undefined);
  assert.equal(await itemRow(lent), undefined);
});

test("requêtes simultanées", { skip: !url && "nécessite TEST_DATABASE_URL" }, async () => {
  const won = (results: PromiseSettledResult<unknown>[]) => {
    for (const r of results) if (r.status === "rejected") code("conflict")(r.reason);
    return results.filter((r) => r.status === "fulfilled").length;
  };
  for (let round = 0; round < 15; round++) {
    const people = await Promise.all(Array.from({ length: 6 }, user));
    const [owner, ...others] = people;
    const item = await sharedItem(owner, await circleOf(...people));

    const proposals = await Promise.allSettled(
      others.map((id) => ex.proposeExchange(db, id, { itemId: item, type: "loan" })),
    );
    assert.equal(won(proposals), 1);
    const loan = (await db.select().from(s.exchanges).where(eq(s.exchanges.itemId, item)))[0];

    assert.equal(
      won(await Promise.allSettled([1, 2, 3].map(() => ex.acceptExchange(db, owner, loan.id)))),
      1,
    );
    await ex.confirmReturn(db, owner, loan.id);

    // Proposer et retirer du cercle en même temps : jamais les deux.
    const race = await Promise.allSettled([
      ex.proposeExchange(db, owner, { itemId: item, type: "gift", recipientId: others[0] }),
      it.setItemCircle(db, owner, item, null),
    ]);
    const { circleId } = await itemRow(item);
    if (race[1].status === "rejected") assert.ok(circleId);
    else assert.equal(circleId, null);
    assert.equal(race[0].status, "fulfilled");

    // Accepter un don pendant la suppression du compte du donneur : état final cohérent.
    const gift = race[0].status === "fulfilled" ? race[0].value : assert.fail();
    const [accepted, deleted] = await Promise.allSettled([
      ex.acceptExchange(db, others[0], gift.id),
      deleteAccount(db, owner),
    ]);
    assert.equal(deleted.status, "fulfilled", String((deleted as PromiseRejectedResult).reason));
    assert.equal((await itemRow(item)).ownerId, accepted.status === "fulfilled" ? others[0] : null);
  }
});
