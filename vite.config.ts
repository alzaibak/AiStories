import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import fs from "node:fs";
import path from "path";
import { rewriteCspHeadersFile } from "./scripts/csp-headers.mjs";

/*
 * `VITE_API_URL` est compilée dans le bundle : sans elle, l'ancien repli de
 * `src/lib/api.ts` visait `http://<hôte>:5000/api/v1`, un port souvent occupé
 * par un autre projet en local — le site déployé aurait alors appelé une API
 * qui n'est pas la sienne. On refuse donc de produire un build de production
 * sans cette variable, au lieu de laisser passer un bundle silencieusement
 * mal configuré.
 *
 * `npm run build:dev` (mode `development`) reste autorisé : il compile l'API
 * en relatif (`/api/v1`) pour un serveur local qui la proxyfie.
 */
const requireApiUrl: Plugin = {
  name: "require-api-url",
  apply: "build",
  config(_config, { mode }) {
    if (mode === "development") return;
    const value = (process.env.VITE_API_URL ?? loadEnv(mode, __dirname, "VITE_").VITE_API_URL ?? "").trim();
    if (!value) {
      throw new Error(
        [
          "VITE_API_URL est absente : build de production annulé.",
          "C'est cette valeur, compilée dans le bundle, qui décide quelle API le site",
          "appelle ; sans elle le site interrogerait sa propre origine (/api/v1), en",
          "silence et probablement à vide.",
          "",
          "Définissez-la puis relancez le build :",
          "  PowerShell : $env:VITE_API_URL = \"https://api.exemple.com/api/v1\"",
          "  bash       : VITE_API_URL=https://api.exemple.com/api/v1 npm run build",
          "ou ajoutez VITE_API_URL=... dans .env ou .env.local à la racine (voir .env.example).",
          "Valeur attendue : URL absolue https://…/api/v1, ou chemin relatif /api/v1",
          "si le site et l'API partagent la même origine.",
        ].join("\n")
      );
    }
    if (!/^(https?:\/\/|\/)/.test(value)) {
      throw new Error(
        `VITE_API_URL doit être une URL absolue (https://…) ou un chemin absolu (/api/v1) ; reçu : "${value}".`
      );
    }
  },
};

/*
 * `_headers.admin` et `robots.admin.txt` vivent dans `public/` parce que c'est
 * la source unique des deux builds, mais ils ne concernent que l'hôte admin :
 * Vite les copie aussi dans `dist/`. On les retire de la sortie publique pour
 * ne pas les publier sur www.
 */
const removeAdminOnlySources: Plugin = {
  name: "remove-admin-only-sources",
  apply: "build",
  closeBundle() {
    for (const file of ["_headers.admin", "robots.admin.txt"]) {
      fs.rmSync(path.resolve(__dirname, "dist", file), { force: true });
    }
  },
};

/*
 * L'origine de l'API dans la CSP est un jeton remplacé au build : la même
 * source sert le développement, la préproduction et la production sans
 * modifier les fichiers à la main.
 */
const renderCspOrigins: Plugin = {
  name: "render-csp-origins",
  apply: "build",
  closeBundle() {
    rewriteCspHeadersFile(path.resolve(__dirname, "dist", "_headers"));
  },
};

export default defineConfig(() => ({
  server: {
    host: "127.0.0.1",
    port: 8080,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:5000",
        changeOrigin: true,
      },
      "/uploads": {
        target: "http://127.0.0.1:5000",
        changeOrigin: true,
      },
    },
    allowedHosts: ['localhost', '127.0.0.1'],
    hmr: {
      overlay: false,
    },
  },
  plugins: [react(), removeAdminOnlySources, renderCspOrigins, requireApiUrl],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
