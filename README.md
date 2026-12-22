# Prêtemain — prototype Netlify

Cette première version met en ligne la maquette interactive de Prêtemain et ajoute une fonction serveur de contrôle.

## Contenu

- `index.html` : maquette interactive existante.
- `netlify.toml` : configuration de publication Netlify.
- `netlify/functions/health.mjs` : endpoint de vérification.

## Déploiement

1. Dans Netlify, choisir **Add new project** puis **Import an existing project**.
2. Connecter GitHub et sélectionner `LydericHancelin/pretemain-netlify`.
3. Laisser la commande de build vide.
4. Définir le répertoire de publication sur `.` si Netlify ne le détecte pas automatiquement.
5. Lancer le déploiement.

Après déploiement, ouvrir `https://VOTRE-SITE.netlify.app/.netlify/functions/health`. La réponse attendue est un JSON contenant `"ok": true`.

## Limites de cette étape

La maquette reste une démonstration côté navigateur. Le schéma PostgreSQL (`db/`, `netlify/database/migrations/`) et les règles métier (`server/`) existent, mais la maquette ne les utilise pas encore : il n'y a ni connexion, ni API, ni stockage distant des photos ni de synchronisation entre utilisateurs. Ne pas y saisir de données personnelles ou réelles.

## Suite envisagée

Mettre en place progressivement le backend et les données de Prêtemain, en respectant le cahier des charges V1 : collecte minimale de données, authentification classique et Google facultatif, cercles, catalogue, prêts et transferts.
