// The page kept in the browser (design https-h1 D3), so that it opens when its address leads nowhere: the hub is off, or
// has another address today, or a name that only the internet knows. It keeps the build and nothing else: no answer of
// the hub, no picture, no token passes through here. The hub is asked for the page first, always; the copy is for when
// it does not answer.
//
// vite.config.ts writes it as dist/sw.js, with the build's files and a name for the build in it: another build is
// another script, and that is how a browser notices. It runs alone, so it imports nothing.

declare const __FILES__: string[];
declare const __BUILD__: string;

/** What this file needs of a service worker; the page's own types do not know one. */
interface Waits extends Event {
  waitUntil(p: Promise<unknown>): void;
}
interface Asks extends Waits {
  readonly request: Request;
  respondWith(r: Promise<Response>): void;
}
const worker = self as unknown as {
  addEventListener(type: 'install' | 'activate', f: (e: Waits) => void): void;
  addEventListener(type: 'fetch', f: (e: Asks) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
};

const PAGE = '/device';
const OURS = 'fractonica-page-';
const NAME = OURS + __BUILD__;
/** An address that leads nowhere says so only after a minute: the copy is shown long before. */
const WAIT_MS = 3000;

worker.addEventListener('install', (e) => {
  const fresh = (path: string) => new Request(path, path.startsWith(`${PAGE}/assets/`) ? {} : { cache: 'reload' });
  e.waitUntil(
    caches
      .open(NAME)
      .then((c) => c.addAll([PAGE, ...__FILES__].map(fresh)))
      .then(() => worker.skipWaiting()),
  );
});

worker.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      // The one before stays: a page that is open still loads a part of itself from it.
      .then((names) => Promise.all(names.filter((n) => n.startsWith(OURS) && n !== NAME).slice(0, -1).map((n) => caches.delete(n))))
      .then(() => worker.clients.claim()),
  );
});

async function page(request: Request): Promise<Response> {
  const asked = fetch(request).catch(() => null);
  const first = await Promise.race([asked, new Promise<null>((r) => setTimeout(r, WAIT_MS, null))]);
  return first ?? (await (await caches.open(NAME)).match(PAGE)) ?? (await asked) ?? Response.error();
}

async function file(request: Request, path: string): Promise<Response> {
  return (await (await caches.open(NAME)).match(path)) ?? (await caches.match(path)) ?? fetch(request);
}

worker.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) {
    return;
  }
  if (request.mode === 'navigate') {
    if (url.pathname === PAGE || url.pathname === `${PAGE}/`) {
      e.respondWith(page(request));
    }
  } else if (__FILES__.includes(url.pathname) || url.pathname.startsWith(`${PAGE}/assets/`)) {
    e.respondWith(file(request, url.pathname));
  }
});
