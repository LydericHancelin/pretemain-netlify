import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import * as s from "../db/schema.js";
import { handleApi } from "../server/api.js";
import type { PhotoStore } from "../server/photos.js";
import { MAX_PHOTO_BYTES, PAGE_SIZE } from "../server/wardrobes.js";
import { openTestDb } from "./support.js";

let db: Db;
let close: () => Promise<void>;
const files = new Map<string, ArrayBuffer>();
const photos: PhotoStore = {
  put: async (key, data) => void files.set(key, data),
  get: async (key) => files.get(key) ?? null,
  remove: async (key) => void files.delete(key),
};

before(async () => {
  ({ db, close } = await openTestDb());
});
after(() => close());

const ORIGIN = "https://pretemain.test";
const PASSWORD = "un mot de passe";

/** Un navigateur : garde son cookie de session d'une requête à l'autre. */
class Browser {
  cookie = "";
  id = "";
  readonly name = `u-${randomUUID().slice(0, 12)}`;

  async send(method: string, path: string, body?: FormData | object, headers: Record<string, string> = {}) {
    const isForm = body instanceof FormData;
    const res = await handleApi(
      new Request(ORIGIN + path, {
        method,
        body: isForm ? body : body && JSON.stringify(body),
        headers: { origin: ORIGIN, cookie: this.cookie, ...headers },
      }),
      { db, photos },
    );
    const cookie = res.headers.get("set-cookie");
    if (cookie) this.cookie = cookie.split(";")[0];
    return res;
  }

  async json(method: string, path: string, body?: FormData | object, status = 200) {
    const res = await this.send(method, path, body);
    const data = await res.json();
    assert.equal(res.status, status, `${method} ${path} : ${JSON.stringify(data)}`);
    return data;
  }
}

async function member() {
  const browser = new Browser();
  const { user } = await browser.json("POST", "/api/auth/register", { username: browser.name, password: PASSWORD }, 201);
  browser.id = user.id;
  return browser;
}

const jpeg = (marker = 0) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, marker, 0, 0, 0, 0, 0, 0, 0]);

function sheet(changes: Record<string, string | undefined> = {}, newPhotos: Uint8Array<ArrayBuffer>[] = [jpeg()], keep: string[] = []) {
  const form = new FormData();
  const fields = {
    name: "Manteau",
    category: "clothing",
    size: "4 ans",
    recommendedAge: "4_5_years",
    condition: "good",
    description: "",
    isAvailable: "true",
    ...changes,
  };
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) form.set(name, value);
  for (const photo of newPhotos) form.append("photo", new File([photo], "photo.jpg"));
  for (const id of keep) form.append("keep", id);
  return form;
}

const create = async (owner: Browser, ...args: Parameters<typeof sheet>) =>
  (await owner.json("POST", "/api/items", sheet(...args), 201)).item;

test("inscription, session, déconnexion, reconnexion", async () => {
  const a = await member();
  assert.equal((await a.json("GET", "/api/me")).user.username, a.name);

  const res = await a.send("POST", "/api/auth/login", { username: a.name.toUpperCase(), password: PASSWORD });
  assert.match(res.headers.get("set-cookie")!, /^__Host-.+; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  const stolen = a.cookie;
  const rows = await db.select().from(s.sessions).where(eq(s.sessions.userId, a.id));
  assert.equal(rows.length, 1, "l'ancienne session est remplacée");
  assert.equal(JSON.stringify(rows).includes(stolen.split("=")[1]), false, "jeton jamais stocké en clair");

  await a.json("POST", "/api/auth/logout");
  a.cookie = stolen;
  assert.equal((await a.json("GET", "/api/me")).user, null, "le cookie ne sert plus après déconnexion");

  await a.json("POST", "/api/auth/login", { username: a.name, password: "mauvais mot de passe" }, 401);
  await a.json("POST", "/api/auth/login", { username: "personne", password: PASSWORD }, 401);
  await new Browser().json("POST", "/api/auth/register", { username: a.name.toUpperCase(), password: PASSWORD }, 409);
  await new Browser().json("POST", "/api/auth/register", { username: "x@y.fr", password: PASSWORD }, 400);
  await new Browser().json("POST", "/api/auth/register", { username: "valide", password: "court" }, 400);
});

test("une session expirée est refusée", async () => {
  const a = await member();
  await db.update(s.sessions).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(s.sessions.userId, a.id));
  await a.json("GET", "/api/items", undefined, 401);
});

test("sans connexion, aucune donnée n'est accessible", async () => {
  const item = await create(await member());
  const visitor = new Browser();
  for (const [method, path] of [
    ["GET", "/api/items"],
    ["GET", "/api/wardrobes"],
    ["GET", "/api/sizes"],
    ["GET", `/api/items/${item.id}`],
    ["GET", `/api/photos/${item.photos[0]}`],
    ["POST", "/api/items"],
    ["PUT", `/api/items/${item.id}`],
    ["PATCH", `/api/items/${item.id}`],
    ["DELETE", `/api/items/${item.id}`],
    ["DELETE", "/api/me"],
  ]) {
    await visitor.json(method, path, undefined, 401);
  }
});

test("une requête venant d'un autre site est refusée", async () => {
  const a = await member();
  const item = await create(a);
  const path = `/api/items/${item.id}`;
  assert.equal((await a.send("DELETE", path, undefined, { origin: "https://pirate.test" })).status, 403);
  assert.equal((await a.send("DELETE", path, undefined, { origin: "null" })).status, 403);
  assert.equal((await a.send("DELETE", path, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
  await a.json("GET", path);
});

test("trois utilisateurs : tout est visible, seul le propriétaire modifie", async () => {
  const [a, b, c] = [await member(), await member(), await member()];
  const item = await create(a, { name: "Poussette", description: "Pliable" });
  const other = await create(b, { name: "Puzzle" });

  for (const viewer of [a, b, c]) {
    const seen = (await viewer.json("GET", `/api/items/${item.id}`)).item;
    assert.deepEqual([seen.name, seen.owner, seen.ownerId], ["Poussette", a.name, a.id]);
    const photo = await viewer.send("GET", `/api/photos/${item.photos[0]}`);
    assert.deepEqual([photo.status, photo.headers.get("content-type")], [200, "image/jpeg"]);
    assert.match(photo.headers.get("cache-control")!, /private/);
    const wardrobe = await viewer.json("GET", `/api/items?owner=${a.id}`);
    assert.deepEqual(wardrobe.items.map((i: { id: string }) => i.id), [item.id]);
  }
  const wardrobes = (await c.json("GET", "/api/wardrobes")).wardrobes;
  const counts = (id: string) => wardrobes.find((w: { id: string }) => w.id === id).itemCount;
  assert.deepEqual([counts(a.id), counts(b.id), counts(c.id)], [1, 1, 0]);
  assert.equal(/passwordHash|googleSubject|scrypt/.test(JSON.stringify(wardrobes)), false);

  const before = files.size;
  for (const intruder of [b, c]) {
    await intruder.json("PUT", `/api/items/${item.id}`, sheet({ name: "Volé" }), 403);
    await intruder.json("PATCH", `/api/items/${item.id}`, { isAvailable: false }, 403);
    await intruder.json("DELETE", `/api/items/${item.id}`, undefined, 403);
  }
  assert.equal(files.size, before, "aucun fichier laissé par les refus");
  // Un propriétaire ne peut pas s'approprier la photo d'un autre par la liste des photos conservées.
  await b.json("PUT", `/api/items/${other.id}`, sheet({}, [], [item.photos[0]]), 409);
  const intact = (await c.json("GET", `/api/items/${item.id}`)).item;
  assert.deepEqual([intact.name, intact.isAvailable, intact.photos], ["Poussette", true, item.photos]);
});

test("le propriétaire ne peut pas être choisi par le formulaire", async () => {
  const [a, b] = [await member(), await member()];
  const item = await create(a, { ownerId: b.id, owner_id: b.id, circleId: randomUUID() });
  assert.equal(item.ownerId, a.id);
});

test("modification : fiche, statut, photos ajoutées, retirées et réordonnées", async () => {
  const a = await member();
  const item = await create(a, {}, [jpeg(1), jpeg(2)]);
  const [first, second] = item.photos;
  const edited = (
    await a.json("PUT", `/api/items/${item.id}`, sheet({ name: "Bottes", category: "shoes", size: "25" }, [jpeg(3)], [second]))
  ).item;
  assert.deepEqual([edited.name, edited.category, edited.size, edited.photos.length], ["Bottes", "shoes", "25", 2]);
  assert.equal(edited.photos[0], second);
  await a.json("GET", `/api/photos/${first}`, undefined, 404);

  const swapped = (await a.json("PUT", `/api/items/${item.id}`, sheet({}, [], [edited.photos[1], second]))).item;
  assert.deepEqual(swapped.photos, [edited.photos[1], second]);

  assert.equal((await a.json("PATCH", `/api/items/${item.id}`, { isAvailable: false })).item.isAvailable, false);
  assert.equal((await a.json("GET", `/api/items/${item.id}`)).item.isAvailable, false);
});

test("suppression : objet, photos et fichiers disparaissent", async () => {
  const a = await member();
  const before = files.size;
  const item = await create(a, {}, [jpeg(1), jpeg(2)]);
  assert.equal(files.size, before + 2);
  await a.json("DELETE", `/api/items/${item.id}`);
  assert.equal(files.size, before);
  await a.json("GET", `/api/items/${item.id}`, undefined, 404);
  await a.json("DELETE", `/api/items/${item.id}`, undefined, 404);
});

test("fiches incomplètes ou invalides refusées", async () => {
  const a = await member();
  const before = files.size;
  for (const form of [
    ...["name", "category", "size", "recommendedAge", "condition", "isAvailable"].map((field) => sheet({ [field]: undefined })),
    sheet({ name: " a " }),
    sheet({ description: "x".repeat(1001) }),
    sheet({ category: "voiture" }),
    sheet({}, []),
    sheet({}, Array.from({ length: 6 }, () => jpeg())),
    sheet({}, [new TextEncoder().encode("<svg onload=alert(1)>")]),
    sheet({}, [new Uint8Array(MAX_PHOTO_BYTES + 1).fill(0xff)]),
  ]) {
    await a.json("POST", "/api/items", form, 400);
  }
  assert.equal((await a.json("GET", `/api/items?owner=${a.id}`)).total, 0);
  assert.equal(files.size, before);
  await a.json("GET", "/api/items/pas-un-uuid", undefined, 404);
  await a.json("GET", "/api/items?category=voiture", undefined, 400);
  await a.json("GET", "/api/inconnu", undefined, 404);
});

test("recherche et filtres, seuls et combinés", async () => {
  const a = await member();
  await create(a, { name: "Écharpe rayée", size: "Taille unique", recommendedAge: "adult", condition: "new" });
  await create(a, { name: "Bottes de pluie", category: "shoes", size: "25", description: "100% caoutchouc" });
  await create(a, { name: "Puzzle", category: "toys", size: "taille unique", isAvailable: "false" });
  const find = async (query: string) =>
    (await a.json("GET", `/api/items?owner=${a.id}&${query}`)).items.map((i: { name: string }) => i.name).sort();

  assert.deepEqual(await find("q=echarpe"), ["Écharpe rayée"]);
  assert.deepEqual(await find("q=PLUIE+bottes"), ["Bottes de pluie"]);
  assert.deepEqual(await find(`q=${encodeURIComponent("100%")}`), ["Bottes de pluie"]);
  assert.deepEqual(await find("q=_____"), []);
  assert.deepEqual(await find(`q=${a.name}+puzzle`), ["Puzzle"]);
  assert.deepEqual(await find("category=shoes"), ["Bottes de pluie"]);
  assert.deepEqual(await find("age=adult"), ["Écharpe rayée"]);
  assert.deepEqual(await find("condition=new"), ["Écharpe rayée"]);
  assert.deepEqual(await find("size=Taille+unique"), ["Puzzle", "Écharpe rayée"]);
  assert.deepEqual(await find("size=Taille+unique&status=available"), ["Écharpe rayée"]);
  assert.deepEqual(await find("status=unavailable"), ["Puzzle"]);
  const { sizes } = await a.json("GET", "/api/sizes");
  assert.equal(sizes.filter((size: string) => size.toLowerCase() === "taille unique").length, 1);
});

test("pagination sans doublon", async () => {
  const a = await member();
  for (let i = 0; i < PAGE_SIZE + 1; i++) await create(a, { name: `Objet ${i}` });
  const first = await a.json("GET", `/api/items?owner=${a.id}`);
  const second = await a.json("GET", `/api/items?owner=${a.id}&page=1`);
  assert.deepEqual([first.total, first.items.length, second.items.length], [PAGE_SIZE + 1, PAGE_SIZE, 1]);
  assert.equal(first.items.some((i: { id: string }) => i.id === second.items[0].id), false);
});

test("suppression de compte : mot de passe exigé, données et sessions effacées", async () => {
  const [a, b] = [await member(), await member()];
  const before = files.size;
  const item = await create(a);
  const cookie = a.cookie;
  await a.json("DELETE", "/api/me", { password: "mauvais mot de passe" }, 403);
  await a.json("DELETE", "/api/me", { password: PASSWORD });
  assert.equal(files.size, before);
  a.cookie = cookie;
  assert.equal((await a.json("GET", "/api/me")).user, null);
  await b.json("GET", `/api/items/${item.id}`, undefined, 404);
  await a.json("POST", "/api/auth/login", { username: a.name, password: PASSWORD }, 401);
});

test("chaque valeur de la base a un libellé français", async () => {
  const path = "../public/labels.js";
  const labels = await import(path);
  assert.deepEqual(Object.keys(labels.CATEGORIES), s.itemCategory.enumValues);
  assert.deepEqual(Object.keys(labels.AGES), s.ageRange.enumValues);
  assert.deepEqual(Object.keys(labels.CONDITIONS), s.itemCondition.enumValues);
});

const ask = async (who: Browser, itemId: string, borrowerId?: string, status = 201) =>
  (await who.json("POST", "/api/loans", { itemId, borrowerId }, status)).id;
const act = (who: Browser, loanId: string, action: string, status = 200) =>
  who.json("PATCH", `/api/loans/${loanId}`, { action }, status);
const loansOf = async (who: Browser) => (await who.json("GET", "/api/loans")).loans;

test("demande d'emprunt : acceptation, suivi, retour, historique", async () => {
  const [a, b, c] = [await member(), await member(), await member()];
  const item = await create(a);
  const loan = await ask(b, item.id);
  const view = async () => {
    const { loanStatus, borrower } = (await c.json("GET", `/api/items/${item.id}`)).item;
    return [loanStatus, borrower];
  };
  assert.deepEqual(await view(), ["pending", null], "le demandeur n'est pas révélé aux autres");
  await ask(c, item.id, undefined, 409);
  await act(b, loan, "accept", 403);
  for (const step of ["accept", "decline", "return"]) await act(c, loan, step, 404);
  await act(a, loan, "return", 409);

  await act(a, loan, "accept");
  assert.deepEqual(await view(), ["active", b.name]);
  await ask(c, item.id, undefined, 409);
  await ask(a, item.id, c.id, 409);
  await a.json("DELETE", `/api/items/${item.id}`, undefined, 409);
  const count = async (status: string) => (await c.json("GET", `/api/items?owner=${a.id}&status=${status}`)).total;
  assert.deepEqual([await count("available"), await count("unavailable")], [0, 1]);
  const wardrobe = (await c.json("GET", "/api/wardrobes")).wardrobes.find((w: { id: string }) => w.id === a.id);
  assert.deepEqual([wardrobe.itemCount, wardrobe.availableCount], [1, 0]);

  await act(b, loan, "return", 403);
  await act(a, loan, "return");
  await act(a, loan, "return", 409);
  assert.deepEqual(await view(), [null, null]);
  for (const party of [a, b]) {
    const [row, ...others] = await loansOf(party);
    assert.deepEqual([row.status, row.owner, row.borrower, others.length], ["completed", a.name, b.name, 0]);
  }
  assert.deepEqual(await loansOf(c), []);

  // L'objet est effacé avec ses photos, mais le prêt reste dans l'historique des deux.
  const before = files.size;
  await a.json("DELETE", `/api/items/${item.id}`);
  assert.equal(files.size, before - 1);
  await b.json("GET", `/api/items/${item.id}`, undefined, 404);
  await ask(b, item.id, undefined, 404);
  assert.equal((await loansOf(b))[0].itemName, "Manteau");
});

test("proposition de prêt : refus, retrait, acceptation par le destinataire seul", async () => {
  const [a, b, c] = [await member(), await member(), await member()];
  const item = await create(a);
  const refused = await ask(a, item.id, b.id);
  await act(a, refused, "accept", 403);
  await act(c, refused, "decline", 404);
  await act(b, refused, "decline");
  await act(b, refused, "accept", 409);
  const withdrawn = await ask(a, item.id, b.id);
  await act(a, withdrawn, "decline");
  assert.deepEqual(
    (await loansOf(b)).map((l: { status: string; withdrawn: boolean }) => [l.status, l.withdrawn]),
    [["declined", true], ["declined", false]],
  );
  await act(b, await ask(a, item.id, b.id), "accept");
});

test("prêts impossibles : soi-même, compte inconnu, objet indisponible, sans connexion", async () => {
  const [a, b] = [await member(), await member()];
  const item = await create(a, { isAvailable: "false" });
  await ask(a, item.id, undefined, 400);
  await ask(a, item.id, a.id, 400);
  await ask(a, item.id, randomUUID(), 404);
  await ask(b, item.id, undefined, 409);
  // Une personne tierce ne peut pas désigner quelqu'un d'autre : la demande est toujours pour elle-même.
  const open = await create(a);
  await ask(b, open.id, a.id);
  assert.equal((await loansOf(b))[0].borrowerId, b.id);
  await act(b, (await loansOf(b))[0].id, "vol", 400);
  await ask(new Browser(), open.id, undefined, 401);
  await new Browser().json("GET", "/api/loans", undefined, 401);
});
