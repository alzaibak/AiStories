# Tests QA

La suite Playwright est dans `specs/`. Elle utilise la configuration
`playwright.config.ts` et deux projets : le site public et l’administration.

## Don natif

Le test permanent est `specs/07-native-donation.spec.ts`. Il simule le pont
Capacitor Android avant le chargement de l’application.

Il vérifie :

- l’arabe et le français ;
- la liste et le détail d’une campagne ;
- tous les champs et le bouton de don désactivés ;
- l’absence de script et de requête Stripe ;
- l’absence de requête `/checkout`, même après un clic forcé ou un submit
  direct ;
- le lien vers la page de don du site.

Prérequis :

1. L’API QA écoute sur `127.0.0.1:5055`.
2. Le site QA écoute sur `127.0.0.1:5173` :
   `npx vite --config scripts/qa/vite.public.qa.config.ts`.
3. `QA_SEED_PASSWORD` est défini et `qa-data.json` a été généré par
   `seed-qa.cjs`.

Commande :

```bash
npm run test:e2e:donation
```

Le script écrit ses artefacts dans `.tmp-playwright-donation/`, ignoré par Git.

## Photos du formulaire de retour

Le test permanent est `specs/08-return-photos.spec.ts`. Il vérifie dans le
navigateur que 8 photos sont acceptées jusqu’à l’envoi et que 9 photos sont
refusées avec le message visible, sans appel au devis. Les captures sont
jointes au rapport Playwright.

Prérequis : le site QA écoute sur `127.0.0.1:5173` :
`npx vite --config scripts/qa/vite.public.qa.config.ts`. L’API est simulée
dans le navigateur, aucun backend n’est nécessaire.

Commande :

```bash
npm run test:e2e:return-photos
```

Le script écrit ses artefacts dans `.tmp-playwright-return-photos/`, ignoré par Git.

## Photos du formulaire de retour avec la vraie API QA

La variante `specs/09-return-photos-api.spec.ts` utilise la vraie API QA et une
commande livrée éligible au retour. Elle se connecte avec le compte lecteur QA,
refuse 9 photos sans appel au devis, envoie 8 photos à l’API réelle, puis
vérifie que le retour est enregistré avec ses 8 photos.

Prérequis :

1. L’API QA écoute sur `127.0.0.1:5055`.
2. Le site QA écoute sur `127.0.0.1:5173`.
3. `QA_SEED_PASSWORD` est défini et `seed-qa.cjs` a été exécuté : il crée la
   commande livrée éligible et remet son état à zéro à chaque lancement.

Commande :

```bash
npm run test:e2e:return-photos-api
```

Le script écrit ses artefacts dans `.tmp-playwright-return-photos-api/`, ignoré par Git.
