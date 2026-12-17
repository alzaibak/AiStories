# Réglages boutique et pages légales (fichiers locaux)

Les informations de la boutique et les pages légales sont stockées dans des
fichiers JSON locaux, ignorés par Git et modifiables à la main. Aucune table
MySQL et aucun formulaire d'administration ne sont utilisés pour ces contenus.

## Fichiers

- `backend/data/shop-settings.json` : nom de la boutique, e-mail de contact et
  informations légales utilisées aussi pour remplacer les marqueurs entre
  crochets (`[NOM DE LA SOCIÉTÉ]`, `[EMAIL]`, etc.) dans les pages légales.
- `backend/data/legal-pages.json` : textes des pages légales.

Les anciens fichiers `backend/data/site-settings.json` restent lus en repli.
Les variables `SHOP_SETTINGS_FILE` et `LEGAL_PAGES_FILE` permettent de choisir
d'autres chemins.

## Exemple `shop-settings.json`

```json
{
  "siteName": {
    "ar": "حكايات إسلامية",
    "en": "Islamic Stories",
    "fr": "Histoires Islamiques"
  },
  "contactEmail": "contact@exemple.fr",
  "legal": {
    "publisherName": "Nom de la société",
    "legalForm": "SARL",
    "capital": "1 000 EUR",
    "address": "1 rue de l'Exemple, 75000 Paris",
    "siret": "123 456 789 00012",
    "phone": "+33 1 00 00 00 00",
    "publicationManager": "Nom du responsable",
    "hostName": "Nom de l'hébergeur",
    "hostAddress": "Adresse de l'hébergeur",
    "hostPhone": "+33 1 00 00 00 01",
    "mediator": "Médiateur de la consommation"
  }
}
```

Un nom simple (`"shopName": "Ma boutique"`) et des champs à plat (`"email"`,
`"address"`, `"phone"`, `"siret"`, etc.) sont aussi acceptés.

## Exemple `legal-pages.json`

Les clés sont `mentions-legales`, `cgv`, `confidentialite` et `cookies`.
`contentHtml` est affiché comme du HTML nettoyé (titres, paragraphes, listes,
gras, liens http(s)/mailto uniquement).

```json
{
  "mentions-legales": {
    "title": "Mentions légales",
    "contentHtml": "<h2>Éditeur du site</h2>\n<p>Le site est édité par <strong>[NOM DE LA SOCIÉTÉ]</strong>.</p>",
    "updatedAt": "2026-12-17T13:04:50.305Z"
  },
  "cgv": {
    "title": "Conditions générales de vente",
    "contentHtml": "<h2>1. Objet</h2>\n<p>...</p>",
    "updatedAt": "2026-12-17T13:04:50.305Z"
  },
  "confidentialite": {
    "title": "Politique de confidentialité",
    "contentHtml": "<h2>Responsable du traitement</h2>\n<p>...</p>",
    "updatedAt": "2026-12-17T13:04:50.305Z"
  },
  "cookies": {
    "title": "Politique de cookies",
    "contentHtml": "<h2>Qu'est-ce qu'un cookie ?</h2>\n<p>...</p>",
    "updatedAt": "2026-12-17T13:04:50.305Z"
  }
}
```

Un même texte (`title` + `contentHtml`) s'affiche dans les trois langues. Pour
des traductions séparées, utiliser `translations: { ar: {...}, en: {...}, fr: {...} }`
ou des blocs `ar`, `en`, `fr` avec `title` et `body`/`contentHtml`.

Si une page ou une clé manque, le modèle par défaut correspondant est affiché.
