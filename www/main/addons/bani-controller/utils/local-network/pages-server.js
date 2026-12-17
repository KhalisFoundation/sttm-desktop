// Serves the Bani Controller and Sangat Sync pages (see desktop-pages.js) to
// phones on this computer's Wi-Fi: http://<this computer>:<port>/control and
// /sync. Only files listed in the pages' manifest are served.
//
// The pages connect back over WebRTC exactly as they do from the website: the
// address and fingerprint go after `#`. A phone that typed the address has no
// `#` part, so the pages are sent with a line that adds it.

import http from 'http';
import fs from 'fs';
import path from 'path';

const { readManifest } = require('./desktop-pages');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
// Pages that connect to this computer, so need its address after `#`.
const CONNECTING_PAGES = ['/control', '/sync'];

/**
 * Starts serving. `pagesDir()` is asked on every request, so a newer copy is
 * served as soon as it's downloaded. `linkParams(localAddress)` gives the part
 * after `#` for a phone that reached this computer at `localAddress`.
 * Resolves with { port, close } once listening: on `port`, or on any free
 * port when that one is taken.
 */
export function startPagesServer({ port, pagesDir, linkParams }) {
  const server = http.createServer((request, response) => {
    const send = (status, body, headers = {}) => {
      response.writeHead(status, headers);
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(405, '', { Allow: 'GET, HEAD' });
      return;
    }
    const dir = pagesDir();
    const manifest = dir && readManifest(dir);
    if (!manifest) {
      send(503, 'The Bani Controller pages are not on this computer yet.', {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/\/+$/, '');
    } catch (error) {
      send(400, '');
      return;
    }
    if (pathname === '') {
      send(302, '', { Location: '/sync' });
      return;
    }
    // /control → control.html; /presenter (the controller's projector preview) → presenter.html
    const page = `${pathname.slice(1)}.html`;
    const isPage = page in manifest.files;
    const file = isPage ? page : pathname.slice(1);
    if (!(file in manifest.files)) {
      const notFound = '404.html' in manifest.files ? path.join(dir, '404.html') : null;
      send(404, notFound ? fs.readFileSync(notFound) : 'Not found', {
        'Content-Type': TYPES['.html'],
      });
      return;
    }
    let body;
    try {
      body = fs.readFileSync(path.join(dir, file));
    } catch (error) {
      send(500, '');
      return;
    }
    if (isPage && CONNECTING_PAGES.includes(pathname)) {
      const localAddress = (request.socket.localAddress || '').replace(/^::ffff:/, '');
      const hash = JSON.stringify(`#${linkParams(localAddress)}`);
      // Before the page's own scripts, so they find the address where they look.
      const addHash = `<script>if(!location.hash)history.replaceState(null,"",${hash})</script>`;
      body = body.toString('utf8').replace('<head>', `<head>${addHash}`);
    }
    send(200, body, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      // Built files have their hash in the name; pages and fonts may change.
      'Cache-Control': file.startsWith('_next/static/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    });
  });

  const listen = (onPort) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(onPort, () => {
        server.removeListener('error', reject);
        resolve(server.address().port);
      });
    });

  return listen(port)
    .catch((error) => {
      if (error.code !== 'EADDRINUSE') throw error;
      return listen(0);
    })
    .then((listening) => ({ port: listening, close: () => server.close() }));
}
