import type { Config } from "@netlify/functions";
import handler from "./api.mjs";

/** Fonction séparée de l'API pour limiter les essais de mots de passe et les inscriptions en masse. */
export default handler;

export const config: Config = {
  path: ["/api/auth/login", "/api/auth/register"],
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
