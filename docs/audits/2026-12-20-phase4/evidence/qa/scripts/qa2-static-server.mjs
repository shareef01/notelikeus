// Minimal static server for the SW two-build update test. Serves <root>/current (a symlink that the
// test flips from build A to build B) with SPA fallback. Run: node qa2-static-server.mjs 4286 <root>
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const port = Number(process.argv[2] ?? 4280);
const root = resolve(process.argv[3] ?? '/mnt/dev-data/archive/notelikeus-p4qa/sw-builds');
const current = join(root, 'current');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const target = normalize(join(current, pathname));
    if (!target.startsWith(current)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    let file = target;
    if (!existsSync(file) || !statSync(file).isFile()) {
      if (extname(pathname)) {
        if (process.env.SW_REQUEST_LOG) console.log(`[req] ${req.method} ${pathname} -> 404 (not in current)`);
        res.writeHead(404).end('not found');
        return;
      }
      file = join(current, 'index.html');
    }
    const ext = extname(file);
    if (process.env.SW_REQUEST_LOG) console.log(`[req] ${req.method} ${pathname} -> ${file.replace(root, '')} (${ext || 'noext'})`);
    const headers = {
      'Content-Type': types[ext] ?? 'application/octet-stream',
      'Cache-Control': ext === '.html' || file.endsWith('sw.js') ? 'no-store' : 'public, max-age=0',
    };
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});
server.listen(port, '127.0.0.1', () => console.log(`serving ${current} on http://127.0.0.1:${port}`));
