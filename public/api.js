/** Appels au serveur. La session est un cookie invisible pour ce code. */
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      body: body instanceof FormData || body === undefined ? body : JSON.stringify(body),
      headers: body === undefined || body instanceof FormData ? {} : { "content-type": "application/json" },
    });
  } catch {
    throw new ApiError("Connexion impossible. Vérifiez votre accès à Internet.", 0);
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  const error = new ApiError(
    data?.error?.message ??
      (res.status === 429 ? "Trop de tentatives. Patientez une minute." : "Une erreur est survenue. Réessayez dans un instant."),
    res.status,
  );
  if (res.status === 401 && !path.startsWith("auth/")) document.dispatchEvent(new Event("session-expired"));
  throw error;
}

const TARGET_BYTES = 700_000;

/**
 * Réduit une photo avant l'envoi. La réencoder retire aussi les informations
 * cachées du fichier, dont la position GPS ajoutée par les téléphones.
 */
export async function compressPhoto(file) {
  let image;
  try {
    image = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(`« ${file.name} » n'est pas une image lisible. Choisissez une photo JPEG ou PNG.`);
  }
  try {
    for (const [side, quality] of [[1400, 0.8], [1200, 0.7], [1000, 0.6], [800, 0.5]]) {
      const scale = Math.min(1, side / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= TARGET_BYTES) return blob;
    }
  } finally {
    image.close();
  }
  throw new Error(`« ${file.name} » n'a pas pu être réduite. Choisissez une autre photo.`);
}
