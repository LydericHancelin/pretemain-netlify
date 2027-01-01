import type { Config, Context } from "@netlify/functions";
import { getDb } from "../../db/index.js";
import { handleApi } from "../../server/api.js";
import { blobPhotoStore } from "../../server/photos.js";

export default (req: Request, context: Context) =>
  handleApi(req, { db: getDb(), photos: blobPhotoStore(context.deploy?.context) });

export const config: Config = {
  path: "/api/*",
  excludedPath: ["/api/auth/login", "/api/auth/register"],
};
