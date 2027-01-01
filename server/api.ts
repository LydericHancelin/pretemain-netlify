import type { Db } from "../db/index.js";
import { ageRange, itemCategory, itemCondition } from "../db/schema.js";
import { AppError, type AppErrorCode } from "./core.js";
import type { ItemInput } from "./items.js";
import { imageType, type PhotoStore } from "./photos.js";
import { createSession, deleteSession, expiredCookie, findSessionUser, readToken, sessionCookie } from "./sessions.js";
import { deleteAccount, registerUser, verifyCredentials } from "./users.js";
import * as wardrobes from "./wardrobes.js";
import * as lending from "./exchanges.js";

export type Services = { db: Db; photos: PhotoStore };
type User = { id: string; username: string };

const STATUS: Record<AppErrorCode, number> = {
  invalid: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const invalid = (message: string) => new AppError("invalid", message);
const notFound = () => new AppError("not_found", "Page introuvable.");

/** Point d'entrée unique de l'API. Ne dépend pas de Netlify, ce qui permet de la tester directement. */
export async function handleApi(req: Request, services: Services): Promise<Response> {
  try {
    return await route(req, services);
  } catch (error) {
    if (error instanceof AppError) {
      return json({ error: { code: error.code, message: error.message } }, STATUS[error.code]);
    }
    console.error(error);
    return json({ error: { code: "internal", message: "Une erreur est survenue. Réessayez dans un instant." } }, 500);
  }
}

async function route(req: Request, { db, photos }: Services): Promise<Response> {
  const url = new URL(req.url);
  const [resource, id, ...rest] = url.pathname.replace(/^\/api\//, "").replace(/\/$/, "").split("/");
  const action = `${req.method} ${resource}${id === undefined ? "" : resource === "auth" ? `/${id}` : "/:id"}`;
  if (rest.length) throw notFound();
  if (req.method !== "GET") assertSameOrigin(req, url);

  const token = readToken(req);
  switch (action) {
    case "POST auth/register": {
      const { username, password } = await readCredentials(req);
      return openSession(db, await registerUser(db, username, password), token, 201);
    }
    case "POST auth/login": {
      const { username, password } = await readCredentials(req);
      const user = await verifyCredentials(db, username, password);
      if (!user) throw new AppError("unauthenticated", "Pseudonyme ou mot de passe incorrect.");
      return openSession(db, user, token);
    }
    case "POST auth/logout":
      if (token) await deleteSession(db, token);
      return json({ ok: true }, 200, { "set-cookie": expiredCookie });
  }

  const user = token ? await findSessionUser(db, token) : undefined;
  if (action === "GET me") return json({ user: user ?? null });
  // Tout ce qui suit exige une session valide.
  if (!user) throw new AppError("unauthenticated", "Connectez-vous pour continuer.");

  switch (action) {
    case "DELETE me": {
      const { password } = await readJson(req);
      if (typeof password !== "string" || !(await verifyCredentials(db, user.username, password))) {
        throw new AppError("forbidden", "Mot de passe incorrect.");
      }
      const { photoKeysToDelete } = await deleteAccount(db, user.id);
      await wardrobes.removeFiles(photos, photoKeysToDelete);
      return json({ ok: true }, 200, { "set-cookie": expiredCookie });
    }
    case "GET wardrobes":
      return json({ wardrobes: await wardrobes.listWardrobes(db) });
    case "GET sizes":
      return json({ sizes: await wardrobes.listSizes(db) });
    case "GET exchanges":
      return json({ exchanges: await lending.listMyExchanges(db, user.id) });
    case "POST exchanges": {
      const body = await readJson(req);
      if (typeof body.itemId !== "string") throw invalid("Objet invalide.");
      if (body.type !== "loan") throw invalid("Type d’échange invalide.");
      if (body.recipientId !== undefined && typeof body.recipientId !== "string") throw invalid("Destinataire invalide.");
      if (body.dueDate !== undefined && typeof body.dueDate !== "string") throw invalid("Date invalide.");
      if (body.note !== undefined && typeof body.note !== "string") throw invalid("Message invalide.");
      return json({ exchange: await lending.proposeExchange(db, user.id, { itemId: uuid(body.itemId), type: "loan", recipientId: body.recipientId ? uuid(body.recipientId) : undefined, dueDate: body.dueDate as string | undefined, note: (body.note as string | undefined)?.slice(0, 500) }) }, 201);
    }
    case "PATCH exchanges/:id": {
      const body = await readJson(req);
      const exchangeId = uuid(id);
      if (body.action === "accept") return json({ exchange: await lending.acceptExchange(db, user.id, exchangeId) });
      if (body.action === "decline") return json({ exchange: await lending.declineExchange(db, user.id, exchangeId) });
      if (body.action === "return") return json({ exchange: await lending.confirmReturn(db, user.id, exchangeId) });
      throw invalid("Action de prêt invalide.");
    }
    case "GET items":
      return json(await wardrobes.listItems(db, readFilters(url.searchParams)));
    case "POST items":
      return json({ item: await save(req, { db, photos }, user, null) }, 201);
    case "GET items/:id":
      return json({ item: await wardrobes.getListedItem(db, uuid(id)) });
    case "PUT items/:id":
      return json({ item: await save(req, { db, photos }, user, uuid(id)) });
    case "PATCH items/:id": {
      const { isAvailable } = await readJson(req);
      if (typeof isAvailable !== "boolean") throw invalid("Statut invalide.");
      return json({ item: await wardrobes.setAvailability(db, user.id, uuid(id), isAvailable) });
    }
    case "DELETE items/:id":
      await wardrobes.deleteItem(db, photos, user.id, uuid(id));
      return json({ ok: true });
    case "GET photos/:id": {
      const data = await photos.get(await wardrobes.findPhotoKey(db, uuid(id)));
      const type = data && imageType(data);
      if (!data || !type) throw new AppError("not_found", "Photo introuvable.");
      return new Response(data, {
        headers: {
          "content-type": type,
          // « private » : jamais dans le cache partagé du CDN, qui la servirait sans connexion.
          "cache-control": "private, max-age=3600",
          "x-content-type-options": "nosniff",
        },
      });
    }
  }
  throw notFound();
}

async function openSession(db: Db, user: User, previousToken: string | undefined, status = 200) {
  if (previousToken) await deleteSession(db, previousToken);
  const token = await createSession(db, user.id);
  return json({ user: { id: user.id, username: user.username } }, status, { "set-cookie": sessionCookie(token) });
}

/** Protection CSRF, en plus de SameSite : une autre page web ne peut pas agir au nom de la personne connectée. */
function assertSameOrigin(req: Request, url: URL) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const sameOrigin = site ? site === "same-origin" : !origin || URL.parse(origin)?.host === url.host;
  if (!sameOrigin) throw new AppError("forbidden", "Requête refusée : origine inattendue.");
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object") throw invalid("Requête invalide.");
  return body as Record<string, unknown>;
}

async function readCredentials(req: Request) {
  const { username, password } = await readJson(req);
  if (typeof username !== "string" || typeof password !== "string") {
    throw invalid("Indiquez un pseudonyme et un mot de passe.");
  }
  return { username, password };
}

function uuid(value: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new AppError("not_found", "Élément introuvable.");
  return value;
}

function oneOf<T extends string>(values: readonly T[], value: unknown, message: string): T {
  if (!values.includes(value as T)) throw invalid(message);
  return value as T;
}

function readFilters(params: URLSearchParams): wardrobes.ItemFilters {
  const get = (name: string) => params.get(name) || undefined;
  const pick = <T extends string>(name: string, values: readonly T[]) => {
    const value = get(name);
    return value === undefined ? undefined : oneOf(values, value, "Filtre invalide.");
  };
  const owner = get("owner");
  const page = Number(get("page") ?? 0);
  if (!Number.isInteger(page) || page < 0 || page > 10_000) throw invalid("Page invalide.");
  const availability = pick("status", ["available", "unavailable"]);
  return {
    ownerId: owner && uuid(owner),
    search: get("q")?.slice(0, 200),
    category: pick("category", itemCategory.enumValues),
    recommendedAge: pick("age", ageRange.enumValues),
    condition: pick("condition", itemCondition.enumValues),
    size: get("size"),
    isAvailable: availability && availability === "available",
    page,
  };
}

/** Lit la fiche envoyée par le formulaire : champs texte, `keep` (photos gardées) et `photo` (nouveaux fichiers). */
async function save(req: Request, { db, photos }: Services, user: User, itemId: string | null) {
  const form = await req.formData().catch(() => {
    throw invalid("Formulaire invalide.");
  });
  const text = (name: string, label: string, min: number, max: number) => {
    const value = form.get(name);
    const clean = typeof value === "string" ? value.normalize("NFC").replaceAll("\r\n", "\n").trim() : "";
    const length = [...clean].length;
    if (length < min || length > max) {
      throw invalid(min ? `${label} : de ${min} à ${max} caractères.` : `${label} : ${max} caractères au maximum.`);
    }
    if (clean.includes("\0")) throw invalid(`${label} : caractère non autorisé.`);
    return clean;
  };
  const sheet: ItemInput = {
    name: text("name", "Nom", 2, 100),
    category: oneOf(itemCategory.enumValues, form.get("category"), "Choisissez une catégorie."),
    size: text("size", "Taille", 1, 50),
    recommendedAge: oneOf(ageRange.enumValues, form.get("recommendedAge"), "Choisissez une tranche d'âge."),
    condition: oneOf(itemCondition.enumValues, form.get("condition"), "Choisissez un état."),
    description: text("description", "Description", 0, 1000),
    isAvailable: oneOf(["true", "false"], form.get("isAvailable"), "Choisissez un statut.") === "true",
  };
  const files = form.getAll("photo").filter((entry) => typeof entry !== "string");
  return wardrobes.saveItem(db, photos, user.id, itemId, sheet, {
    keep: form.getAll("keep").map((value) => uuid(String(value))),
    added: await Promise.all(files.map((file) => file.arrayBuffer())),
  });
}
