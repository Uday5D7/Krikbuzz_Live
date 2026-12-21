import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createDatabase } from './db.js';
import { createPubSub } from './pubsub.js';
import { WebSocketHub } from './ws.js';
import { createApiRouter } from './routes.js';
import { seedDemoMatchIfEmpty, startDemoSimulator } from './simulator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStaticFile(req, res, url) {
  let reqPath = decodeURIComponent(url.pathname);
  if (reqPath === '/') reqPath = '/index.html';

  const safePath = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for client routes (avoid falling back for missing static assets with extensions)
    if (!path.extname(reqPath)) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    } else {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const isSw = path.basename(filePath) === 'sw.js';

  const headers = {
    'Content-Type': mime,
    'Cache-Control': isSw ? 'no-cache' : ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  };
  if (isSw) headers['Service-Worker-Allowed'] = '/';
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

/**
 * Factory creating a complete Krikbuzz Live server instance.
 * Supports dependency injection (`sharedBus`, `databasePath`, `enableSimulator`, `seedInitialBalls`)
 * so contract tests and 2-instance Redis-style pub/sub tests run cleanly in isolation.
 */
export async function createApp(overrides = {}) {
  const { sharedBus = null, seedInitialBalls = 14, ...configOverrides } = overrides;
  const config = loadConfig(configOverrides);
  const db = createDatabase(config.databasePath, config);

  if (seedInitialBalls > 0) {
    await seedDemoMatchIfEmpty({ db, config, initialBalls: seedInitialBalls });
  }

  const pubsub = await createPubSub(config, sharedBus);
  const hub = new WebSocketHub({ db, pubsub, instanceId: config.instanceId });
  await hub.init();

  const handleApi = createApiRouter({ db, hub, config, pubsub });

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const handled = await handleApi(req, res, url);
    if (!handled) {
      serveStaticFile(req, res, url);
    }
  });

  hub.attach(server);

  let simulator = null;

  async function start(port = config.port, host = config.host) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    const addr = server.address();
    if (config.enableSimulator) {
      simulator = startDemoSimulator({ db, hub, config });
    }
    return {
      port: typeof addr === 'object' && addr ? addr.port : port,
      host,
      url: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : port}`,
      wsUrl: `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : port}/ws`,
    };
  }

  async function stop() {
    if (simulator) simulator.stop();
    hub.close();
    await pubsub.close();
    await new Promise((resolve) => {
      if (server.listening) server.close(() => resolve());
      else resolve();
    });
    db.close();
  }

  return { server, db, hub, pubsub, config, start, stop };
}
