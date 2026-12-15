import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILT_DOCS_DIR = path.resolve(__dirname, '../docs/.vitepress/dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStaticDocsInDev(): Plugin {
  return {
    name: 'games-hub-static-docs-dev',
    configureServer(server) {
      if (process.env.DOCS_DEV_ORIGIN) return;
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0] ?? '';
        if (rawUrl !== '/docs' && !rawUrl.startsWith('/docs/')) {
          return next();
        }
        if (!fs.existsSync(path.join(BUILT_DOCS_DIR, 'index.html'))) {
          return next();
        }
        if (rawUrl === '/docs') {
          res.statusCode = 308;
          res.setHeader('Location', '/docs/');
          res.end();
          return;
        }

        let rel: string;
        try {
          rel = decodeURIComponent(rawUrl.slice('/docs/'.length));
        } catch {
          res.statusCode = 400;
          res.end('Bad Request');
          return;
        }
        if (rel.includes('\\') || rel.includes('\0') || rel.split('/').includes('..')) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }

        const trimmed = rel.replace(/^\/+|\/+$/g, '');
        const candidates =
          trimmed === ''
            ? [path.join(BUILT_DOCS_DIR, 'index.html')]
            : [
                path.join(BUILT_DOCS_DIR, trimmed),
                path.join(BUILT_DOCS_DIR, trimmed, 'index.html'),
                path.join(BUILT_DOCS_DIR, `${trimmed}.html`),
              ];

        const match = candidates.find((p) => {
          try {
            return fs.statSync(p).isFile();
          } catch {
            return false;
          }
        });

        if (match) {
          const ext = path.extname(match).toLowerCase();
          res.statusCode = 200;
          res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
          fs.createReadStream(match).pipe(res);
          return;
        }

        const notFound = path.join(BUILT_DOCS_DIR, '404.html');
        res.statusCode = 404;
        if (fs.existsSync(notFound)) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          fs.createReadStream(notFound).pipe(res);
        } else {
          res.end('Doc page not found');
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serveStaticDocsInDev()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/multiplayer/ws': { target: 'http://127.0.0.1:8080', ws: true },
      '/multiplayer/voice': { target: 'http://127.0.0.1:8080', ws: true },
      '/play-files': 'http://127.0.0.1:8080',
      '/covers': 'http://127.0.0.1:8080',
      '/docs': process.env.DOCS_DEV_ORIGIN ?? 'http://127.0.0.1:8080',
    },
  },
});
