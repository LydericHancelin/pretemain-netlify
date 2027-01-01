import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Une erreur de syntaxe ou un import manquant dans public/ bloque l'application sur « Chargement… ».
 * Node lit et relie tous les modules avant d'exécuter le premier : arriver jusqu'à l'absence
 * de `document`, qui n'existe que dans un navigateur, prouve qu'ils sont tous valides.
 */
test("les modules de l'interface se chargent sans erreur de syntaxe ni import manquant", async () => {
  const entry = "../public/app.js";
  await assert.rejects(import(entry), { name: "ReferenceError", message: "document is not defined" });
});
