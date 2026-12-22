export default async function handler() {
  return new Response(
    JSON.stringify({
      ok: true,
      app: "pretemain",
      prototype: "netlify-functions",
      message: "Le serveur Netlify répond correctement."
    }),
    {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" }
    }
  );
}
