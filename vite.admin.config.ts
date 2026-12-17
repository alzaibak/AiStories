import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react-swc';
import fs from 'node:fs';
import path from 'path';
import { rewriteCspHeadersFile } from './scripts/csp-headers.mjs';

const adminHtmlFallback: Plugin = {
  name: 'admin-html-fallback',
  configureServer(server) {
    server.middlewares.use((request, _response, next) => {
      const requestPath = request.url?.split('?')[0] || '';
      const isHtmlNavigation = request.method === 'GET' &&
        request.headers.accept?.includes('text/html') &&
        !requestPath.startsWith('/api/') &&
        !requestPath.startsWith('/@') &&
        !/\.[^/]+$/.test(requestPath);

      if (isHtmlNavigation && requestPath !== '/index.admin.html') {
        const query = request.url?.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
        request.url = `/index.admin.html${query}`;
      }
      next();
    });
  }
};

/*
 * Le dossier `public/` est partagé par les deux builds : Vite y copie tout
 * jusque dans `dist-admin/`, y compris les fichiers propres au site public
 * (plan du site, security.txt, manifeste PWA, polices, bootstrap de thème…).
 *
 * Ce plugin installe les fichiers d'en-têtes de l'administration après la
 * copie, retire les sources `.admin`, puis applique une **liste blanche** à la
 * sortie : seul le contenu attendu survit. Une liste noire serait à maintenir
 * à chaque ajout dans `public/` ; ici un fichier public ajouté demain ne peut
 * pas fuiter par oubli.
 */
const adminSecurityFiles: Plugin = {
  name: 'admin-security-files',
  apply: 'build',
  closeBundle() {
    const outDir = path.resolve(__dirname, 'dist-admin');
    const install = (source: string, target: string) => {
      const from = path.resolve(__dirname, source);
      fs.copyFileSync(from, path.join(outDir, target));
      fs.rmSync(path.join(outDir, path.basename(source)), { force: true });
    };
    install('public/_headers.admin', '_headers');
    install('public/robots.admin.txt', 'robots.txt');
    rewriteCspHeadersFile(path.join(outDir, '_headers'));

    /*
     * Liste blanche de la sortie admin — tout le reste est supprimé :
     * - `_headers`, `robots.txt` : installés juste ci-dessus depuis
     *   `public/_headers.admin` et `public/robots.admin.txt` ;
     * - `index.admin.html`, `assets/` : entrée et bundles produits par Vite ;
     * - `brand/` : les icônes de `index.admin.html` y pointent.
     *
     * Écarté volontairement, entre autres : sitemap.xml, .well-known/,
     * theme-init.js, site.webmanifest, fonts/ (aucun `@font-face` dans le CSS
     * de l'admin), robots.txt et _headers publics, sources `.admin`.
     */
    const allowed = new Set(['_headers', 'robots.txt', 'index.admin.html', 'assets', 'brand']);
    const removed: string[] = [];
    for (const entry of fs.readdirSync(outDir)) {
      if (!allowed.has(entry)) {
        fs.rmSync(path.join(outDir, entry), { recursive: true, force: true });
        removed.push(entry);
      }
    }
    // Rien ne disparaît en silence : une sortie inattendue (manifeste, service
    // worker, chunk généré ailleurs) doit être visible dans le journal du build
    // pour être soit ajoutée à la liste blanche, soit traitée comme une fuite.
    if (removed.length > 0) {
      this.warn(
        `admin-security-files : ${removed.length} entrée(s) retirée(s) de dist-admin/ (hors liste blanche) : ` +
        removed.sort().join(', ')
      );
    }
  }
};

export default defineConfig({
  define: {
    'import.meta.env.VITE_APP_TARGET': JSON.stringify('admin')
  },
  root: process.cwd(),
  server: {
    host: '127.0.0.1',
    port: 8081,
    allowedHosts: ['localhost', '127.0.0.1'],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true
      },
      '/uploads': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true
      }
    }
  },
  plugins: [react(), adminHtmlFallback, adminSecurityFiles],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') }
  },
  build: {
    outDir: 'dist-admin',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'index.admin.html')
    }
  }
});
