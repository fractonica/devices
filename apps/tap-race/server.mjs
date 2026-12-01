// tap-race: a Fractonica web app (fr app dev apps/tap-race to work on it, fr app deploy apps/tap-race to run it on a
// hub) that finds the first to press a button after a reference signal, and lights and sounds only the winner's
// device. Design: docs/design/tap-race-t1.md; the client API: API.md (also GET /v1/docs).
//
//   ws://<hub>:8310/v1        the API: JSON messages both ways
//   GET  /                    the test page
//   GET  /v1/state            the state, as JSON
//   GET  /v1/devices          the devices that could play
//   GET  /v1/info, /v1/docs   what this is, and API.md
//   POST /v1/<command>        one command (its fields as the JSON body), for scripts
//
// The hub gives it its port, data folder, URL and app token; startApp() reads them (run by hand it says how to run
// it). Settings: PANEL=off leaves the UNO Q's front panel alone; QONU_PANEL another panel address (host:port).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startApp } from '@fractonica/sdk/app';

import { API, TapRaceApp } from './lib/app.mjs';
import { Panel } from './lib/panel.mjs';
import { accept } from './lib/ws.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const started = await startApp();
const { hub, port, dataDir, version } = started;

/** A JSON file kept in memory, written whole (through a temporary file, so a crash leaves the old one). */
function jsonStore(file) {
  let cache;
  try {
    cache = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    cache = null;
  }
  return {
    load: () => (cache ? structuredClone(cache) : null),
    save(v) {
      cache = structuredClone(v);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, `${JSON.stringify(cache, null, 1)}\n`);
      renameSync(`${file}.tmp`, file);
    },
  };
}

/** Hub µs now: this process's clock plus the hub's offset from the SDK's pings (one machine: well under a ms). */
const nowUs = () => (performance.timeOrigin + performance.now() + (hub.stats().hubClockOffsetMs ?? 0)) * 1000;

const app = new TapRaceApp({ hub, store: jsonStore(join(dataDir, 'tap-race.json')), version, nowUs });
if (process.env.PANEL !== 'off') {
  const panel = new Panel({ app });
  app.panel = panel;
  panel.start();
}

const files = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
  '/client/tap-race-client.mjs': ['client/tap-race-client.mjs', 'text/javascript; charset=utf-8'],
  '/v1/docs': ['API.md', 'text/markdown; charset=utf-8'],
};
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' };

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS }).end(`${JSON.stringify(body)}\n`);
};

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...CORS, 'access-control-allow-methods': 'GET, POST' }).end();
    } else if (req.method === 'GET' && files[path]) {
      const [file, type] = files[path];
      const body = readFileSync(join(here, file));
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', ...(path.startsWith('/v1') ? CORS : {}) }).end(body);
    } else if (req.method === 'GET' && path === '/v1/state') {
      json(res, 200, app.state());
    } else if (req.method === 'GET' && path === '/v1/devices') {
      json(res, 200, { devices: app.players.candidates() });
    } else if (req.method === 'GET' && path === '/v1/info') {
      json(res, 200, { app: 'tap-race', version, api: API, socket: '/v1', docs: '/v1/docs' });
    } else if (req.method === 'POST' && path.startsWith('/v1/')) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 64 * 1024) {
          json(res, 413, { t: 'error', code: 'too_big', message: 'at most 64 KB' });
          return;
        }
      }
      let fields = {};
      if (body.trim()) {
        try {
          fields = JSON.parse(body);
        } catch {
          json(res, 400, { t: 'error', code: 'invalid_json', message: 'the body is one JSON object' });
          return;
        }
      }
      const reply = await app.command({ ...fields, t: path.slice(4) });
      json(res, reply.t === 'error' ? 400 : 200, reply);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found\n');
    }
  } catch (e) {
    console.error(`${req.method} ${path}: ${e?.stack ?? e}`);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end('internal error\n');
    } else {
      res.destroy();
    }
  }
});

server.on('upgrade', (req, socket, head) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path !== '/v1') {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const ws = accept(req, socket, head);
  if (ws) {
    app.attach(ws);
  }
});

server.listen(port, () => console.log(`tap-race ${version} on port ${port}: ws://<hub>:${port}/v1, the test page at http://<hub>:${port}/`));

started.onStop(() => server.close());
