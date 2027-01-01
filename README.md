# Prêtemain

Application web où chaque personne tient sa garde-robe d'objets et de vêtements, et consulte celles des autres.

## Règles de cette version

- Un compte demande un pseudonyme et un mot de passe. Ni e-mail, ni nom réel.
- Toute personne connectée voit toutes les garde-robes. Sans connexion, rien n'est visible.
- Seul le propriétaire crée, modifie ou supprime ses objets.
- Un objet se prête sur demande d'un membre ou sur proposition du propriétaire ; l'autre personne accepte ou refuse. Une seule demande ou un seul prêt à la fois par objet. Seul le propriétaire confirme le retour.
- Tous les membres voient qui emprunte un objet prêté. Une demande en attente ne révèle pas son auteur aux autres.
- Un objet a un nom, de 1 à 5 photos, une catégorie, une taille, une tranche d'âge, un état, un statut, et une description facultative.

Sans e-mail, un mot de passe oublié ne peut pas être récupéré.

## Architecture

| Dossier | Rôle |
| --- | --- |
| `public/` | Interface, **seul dossier mis en ligne**. JavaScript natif, sans étape de build. |
| `netlify/functions/` | Points d'entrée : `api` (toute l'API), `auth` (connexion et inscription, limitées à 20 essais par minute et par adresse IP), `health`. |
| `server/` | Règles métier. `api.ts` traite les requêtes, `wardrobes.ts` les garde-robes, `exchanges.ts` et `loans.ts` les prêts, `sessions.ts` les sessions, `photos.ts` le stockage. |
| `db/` et `netlify/database/migrations/` | Schéma PostgreSQL et migrations, appliquées par Netlify au déploiement. |
| `tests/` | Tests des règles métier et de l'API à plusieurs utilisateurs. |
| `docs/maquette-v2.html` | Maquette d'origine, pour référence. |

**Sessions** : jeton aléatoire dans un cookie `HttpOnly`, `Secure`, `SameSite=Lax`, valable 30 jours. Seul son hash est en base.

**Photos** : réduites dans le navigateur, ce qui retire aussi la position GPS, puis enregistrées dans Netlify Blobs. Elles ne sont servies qu'aux personnes connectées. Les prévisualisations écrivent dans un espace séparé et ne touchent jamais aux photos de production.

## Réintroduire les cercles et les dons

Les tables et les règles des cercles, invitations, commentaires et dons sont conservées et testées (`server/circles.ts`, `server/exchanges.ts`), mais aucune route ne les expose. Pour revenir aux cercles, remplacer la règle de lecture `isListed` de `server/wardrobes.ts` par `canViewItem` (`server/core.ts`), et retirer `"everyone"` de l'appel à `proposeExchange` dans `server/api.ts`. Les objets créés d'ici là n'ont pas de cercle : ils deviendront privés jusqu'à ce que leur propriétaire les partage.

## Développement

```bash
npm install
npm run typecheck
npm test
netlify dev
env -u NETLIFY_DB_URL netlify db migrations apply   # base locale, pendant que netlify dev tourne
```

`npm test` utilise un PostgreSQL embarqué. Le test de requêtes simultanées demande une base vide et jetable, indiquée par `TEST_DATABASE_URL`.

`netlify dev` affiche 404 à la place de certains refus 403 : il rejoue ces requêtes pour imiter le CDN.

Après une modification de `db/schema.ts` : `npm run db:generate -- --name description_du_changement`. Ne jamais modifier une migration existante.
