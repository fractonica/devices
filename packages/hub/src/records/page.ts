// `/device` on the client port (design web-device-w1 D2): the page that makes a browser a device, a static build
// (packages/device-page/dist). It comes from this port because it talks to this port: the same origin, so what the page
// may connect to can be said in one word, and the pairing link in its address goes nowhere else. It holds no secret and
// nothing of this hub: whoever opens it without a code gets a page that asks for one.

import { createReadStream, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { extname, join } from 'node:path';

import { devicePageDir, servedDist } from '@fractonica/host';

import { notFound } from './util.ts';

export interface DevicePage {
  serve(req: IncomingMessage, res: ServerResponse, path: string): void;
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json',
};
/**
 * The hub's root certificate, for a device to install (cert.ts). With this type, and not called an attachment, an iPhone
 * asks to add it (*inferred*), and the others save it as a file. It is public: every visitor of the https port is
 * shown it.
 */
const CERT_PATH = '/device/hub.crt';
/** The page's service worker (packages/device-page/src/sw.ts): it may answer for `/device` itself, one step above it. */
const WORKER = 'sw.js';
/** A file of the build: one folder deep, no dot files, nothing that climbs. */
const FILE_RE = /^\/device\/((?:[A-Za-z0-9_-]+\/)?[A-Za-z0-9_-][A-Za-z0-9._-]*)$/;
const HOST_RE = /^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$|^\[[0-9A-Fa-f:.]{2,45}\](?::\d{1,5})?$/;

/**
 * What the page may do. `'self'` covers a WebSocket of the same host in today's browsers; the older ones want it named.
 * `secure`: this hub's own https addresses (`desk.local:7425`): the plain page asks there whether it is trusted, and the
 * secure one goes on over another of them when its own does not answer (design https-h1).
 */
export function pageCsp(host: string | undefined, secure: readonly string[] = [], agent = ''): string {
  const ws = host !== undefined && HOST_RE.test(host) ? ` ws://${host} wss://${host}` : '';
  const also = secure.filter((h) => HOST_RE.test(h) && h !== host);
  const files = also.map((h) => ` https://${h}`).join('');
  const talk = files + also.map((h) => ` wss://${h}`).join('');
  return [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval'${oldWebKit(agent) ? " 'unsafe-eval'" : ''}`,
    "worker-src 'self' blob:",
    "style-src 'self'",
    "font-src 'self'",
    `img-src 'self' blob: data:${files}`,
    `media-src 'self' blob:${files}`,
    `connect-src 'self'${ws}${talk}`,
    'frame-src http: https:', // what `show page` puts there; each in a sandbox of its own
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Safari and the web view of an app before version 16 do not know `'wasm-unsafe-eval'` and let no WebAssembly start
 * without the wider word (*inferred* from the CSP support tables; no such device was tried). Nobody else is given it.
 */
export function oldWebKit(agent: string): boolean {
  const v = /\b(?:iPhone|CPU) OS (\d+)[_ ]/.exec(agent)?.[1] ?? (/Macintosh/.test(agent) && !/Chrom/.test(agent) ? /\bVersion\/(\d+)[.\d]* .*Safari/.exec(agent)?.[1] : undefined);
  return /AppleWebKit/.test(agent) && v !== undefined && Number(v) < 16;
}

const NOT_BUILT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fractonica: not built</title></head>
<body><h1>The device page is not built</h1><p>On the machine this hub runs on: <code>fr doctor --fix</code>, then load this page again.</p></body></html>
`;

/** `sourceDir`: the checkout the hub runs from. `root`: the certificate there is now; `secure`: the https addresses. */
export function createDevicePage(sourceDir: string, { root = () => null, secure = () => [] }: { root?: () => Buffer | null; secure?: () => string[] } = {}): DevicePage {
  const dist = servedDist(devicePageDir(sourceDir));
  return {
    serve(req, res, path) {
      const common = {
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        // Over plain http a browser only complains about it.
        ...((req.socket as Partial<TLSSocket>).encrypted ? { 'Cross-Origin-Opener-Policy': 'same-origin' } : {}),
      };
      if (path === '/device' || path === '/device/') {
        let html: Buffer | null = null;
        try {
          html = readFileSync(join(dist, 'index.html'));
        } catch {
          // no build: said on the page
        }
        const body = html ?? Buffer.from(NOT_BUILT);
        res.writeHead(html ? 200 : 503, {
          ...common,
          'Content-Type': TYPES['.html']!,
          'Content-Length': String(body.length),
          'Content-Security-Policy': pageCsp(req.headers.host, secure(), req.headers['user-agent']),
          'Cache-Control': 'no-cache',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      const crt = path === CERT_PATH ? root() : null;
      if (crt) {
        res.writeHead(200, { ...common, 'Content-Type': 'application/x-x509-ca-cert', 'Content-Length': String(crt.length), 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : crt);
        return;
      }
      const name = FILE_RE.exec(path)?.[1];
      const type = name === undefined ? undefined : TYPES[extname(name)];
      let size = -1;
      try {
        const st = name !== undefined && type !== undefined ? statSync(join(dist, name)) : null;
        size = st?.isFile() ? st.size : -1;
      } catch {
        // not there
      }
      if (size < 0) {
        throw notFound('no such file');
      }
      res.writeHead(200, { ...common, ...(name === WORKER ? { 'Service-Worker-Allowed': '/device' } : {}), 'Content-Type': type!, 'Content-Length': String(size), 'Cache-Control': name!.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(join(dist, name!))
        .on('error', () => res.destroy())
        .pipe(res);
    },
  };
}
