import { getStore } from "@netlify/blobs";

export type PhotoStore = {
  put(key: string, data: ArrayBuffer): Promise<void>;
  get(key: string): Promise<ArrayBuffer | null>;
  remove(key: string): Promise<void>;
};

/**
 * Photos dans Netlify Blobs. Les prévisualisations écrivent dans leur propre espace :
 * comme leur base est une copie de la production, elles peuvent lire les photos
 * de production, mais jamais les modifier ni les effacer.
 */
export function blobPhotoStore(deployContext: string | undefined): PhotoStore {
  const open = (name: string) => getStore({ name, consistency: "strong" });
  const isProduction = deployContext === "production";
  const own = open(isProduction ? "photos" : "photos-preview");
  return {
    put: async (key, data) => void (await own.set(key, data)),
    get: async (key) =>
      (await own.get(key, { type: "arrayBuffer" })) ??
      (isProduction ? null : await open("photos").get(key, { type: "arrayBuffer" })),
    remove: (key) => own.delete(key),
  };
}

/** Le type est déduit du contenu : celui annoncé par le navigateur n'est pas fiable. */
export function imageType(data: ArrayBuffer): "image/jpeg" | "image/png" | "image/webp" | null {
  const head = Buffer.from(data.slice(0, 12)).toString("latin1");
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return null;
}
