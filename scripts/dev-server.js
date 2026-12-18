// Local preview: runs the Worker in Node with an in-memory database. Data is lost when it stops.
//   node test/dev-server.js   then open http://localhost:8787
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import worker from '../worker/index.js';
import { fakeD1 } from '../test/d1.js';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.bin': 'application/octet-stream', '.gz': 'application/gzip', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const root = join(import.meta.dirname, '..', 'public');
const files = new Map();
const env = {
  DB: fakeD1(),
  // Photos are kept in memory for the preview.
  PHOTOS: {
    put: async (k, v, o) => files.set(k, { v, o }),
    get: async (k) => (files.has(k) ? { body: files.get(k).v, httpMetadata: files.get(k).o.httpMetadata, arrayBuffer: async () => files.get(k).v } : null),
    delete: async (k) => files.delete(k),
    list: async ({ prefix = '' } = {}) => ({ objects: [...files.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
  },
  ASSETS: {
    async fetch(request) {
      let path = normalize(new URL(request.url).pathname);
      // Like Cloudflare: /privacy serves privacy.html; any other path without an extension is the app.
      if (path !== '/' && !extname(path)) path = await readFile(join(root, `${path}.html`)).then(() => `${path}.html`, () => '/index.html');
      if (path === '/') path = '/index.html';
      try { return new Response(await readFile(join(root, path)), { headers: { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' } }); }
      catch { return new Response('Not found', { status: 404 }); }
    },
  },
};

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const request = new Request(`http://localhost:8787${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
  const response = await worker.fetch(request, env);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(8787, () => console.log('http://localhost:8787'));
