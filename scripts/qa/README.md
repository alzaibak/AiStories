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
