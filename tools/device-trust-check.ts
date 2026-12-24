// The device page where the hub's certificate is trusted, and where its address leads nowhere (design https-h1), in a
// real browser: the plain address leads to the secure page by itself and without a warning; a browser that does not
// trust it stays, and shows how to for each kind of device; the page opens when its name is gone, and goes on over the
// hub's other address as the same device; it opens while the hub is off, and is back when the hub is.
//
//   (cd packages/device-page && node node_modules/vite/bin/vite.js build)      # the page the hub serves
//   node --conditions=@fractonica/source tools/device-trust-check.ts [--shots <folder>]
//
// Nothing is installed on this machine: one Chrome, with a profile of its own, is told to trust one key
// (--ignore-certificate-errors-spki-list), which is what an installed root comes to. `plain.test` and `home.test` are
// this machine for that Chrome alone. Its camera is Chrome's own test picture.

import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeCert, readCert } from '../packages/hub/src/records/cert.ts';
import { startPrivateHub } from '../tests/sim/lib/private-hub.ts';
import { haveChrome, launchChrome } from './chrome.mjs';

const at = process.argv.indexOf('--shots');
const shots = at >= 0 ? process.argv[at + 1] : undefined;
if (!haveChrome()) {
  console.error('no Chrome on this machine (set CHROME=)');
  process.exit(2);
}
if (shots) {
  mkdirSync(shots, { recursive: true });
}

const hub = await startPrivateHub();
// A private hub is at 127.0.0.1 alone; a hub at home has a name as well. So it gets a certificate for both.
const pem = makeCert(['home.test', '127.0.0.1'], 'Home');
mkdirSync(join(hub.home, 'https'), { recursive: true });
writeFileSync(join(hub.home, 'https', '127.0.0.1.pem'), pem, { mode: 0o600 });
await hub.restart();
await hub.api.ok('network_set', { ssid: 'lab-wifi' });
const line = hub.lines.findLast((l) => l.event === 'listening')! as unknown as { client_port: number; client_tls_port: number };
const [plain, secure, other] = [`http://plain.test:${line.client_port}`, `https://home.test:${line.client_tls_port}`, `https://127.0.0.1:${line.client_tls_port}`];
const key = createHash('sha256').update(createPublicKey(createPrivateKey(readCert(pem).key)).export({ type: 'spki', format: 'der' })).digest('base64');

const profile = mkdtempSync(join(tmpdir(), 'fractonica-trust-'));
type Chrome = Awaited<ReturnType<typeof launchChrome>>;
type Page = Awaited<ReturnType<Chrome['open']>>;
/** The same browser started again: what it kept is there. */
const browser = (o: { trusts: boolean; names: string }) =>
  launchChrome({
    args: [`--user-data-dir=${profile}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--host-resolver-rules=${o.names}`, ...(o.trusts ? [`--ignore-certificate-errors-spki-list=${key}`] : [])],
  });
const ALL = 'MAP *.test 127.0.0.1';
const PHONE = { width: 390, height: 844, scale: 2 };

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T> | T, ms = 8000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(get).catch(() => null);
    if (v) {
      return v as NonNullable<T>;
    }
    if (Date.now() > end) {
      throw new Error(`waited ${ms / 1000} s for ${what}`);
    }
    await pause(30);
  }
}
let bad = 0;
let chrome: Chrome;
let page: Page;
const shot = async (name: string) => (shots ? page.screenshot(join(shots, `${name}.png`)) : undefined);
async function check(what: string, f: () => Promise<unknown>): Promise<void> {
  const t0 = performance.now();
  try {
    const said = await f();
    console.log(`ok    ${what}${typeof said === 'string' ? `: ${said}` : ''}  (${Math.round(performance.now() - t0)} ms)`);
  } catch (e) {
    bad++;
    console.log(`BAD   ${what}: ${(e as Error).message}\n      at ${String(await page?.evaluate('location.href').catch(() => ''))}: ${String(await page?.evaluate('document.body.innerText').catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`);
    await shot(`bad-${bad}`).catch(() => undefined);
  }
}
const must = (ok: unknown, why: string): void => {
  if (!ok) {
    throw new Error(why);
  }
};
const ask = (expression: string) => page.evaluate(expression);
const press = (words: string) =>
  ask(`(() => { const b = [...document.querySelectorAll('button, a.plate')].find((x) => x.offsetParent && x.textContent.startsWith(${JSON.stringify(words)})); b?.click(); return !!b; })()`).then((ok) => must(ok, `no button ${words}`));
const online = (where: string, ms?: number) => until(`the device to be online at ${where}`, async () => (await ask('location.origin')) === where && (await ask('document.documentElement.dataset.node')) === 'online', ms);
const code = async () => (await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code;
interface Row {
  device_id: string;
  presence: string;
  router: { properties: Record<string, unknown> };
}
/** A page of its own at an address that may send it on at once: `open` itself would wait for the page that is gone. */
async function visit(url: string): Promise<void> {
  page = await chrome.open('data:text/html,<html data-ready="1">', PHONE);
  await page.send('Page.navigate', { url });
}
const row = (device: string) => hub.api.ok<Row>('device_get', { device });
const clients = async (name: string) => (await hub.api.ok<{ clients: { name: string; revoked?: number }[] }>('client_list')).clients.filter((c) => c.name === name && !c.revoked).length;

try {
  chrome = await browser({ trusts: false, names: ALL });
  let hall = '';
  await check('not trusted: the plain page stays, and is a device', async () => {
    await visit(`${plain}/device#code=${await code()}&name=Hall`);
    await online(plain);
    hall = (await row('hall')).device_id;
    must(!(await ask('isSecureContext')), 'this browser trusts the plain address: nothing is tested');
  });
  await check('it shows the steps for each kind of device', async () => {
    const seen: string[] = [];
    for (const [name, ua, touch] of [
      ['mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 0],
      ['windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 0],
      ['android', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 5],
      ['iphone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1', 5],
      ['linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 0],
    ] as const) {
      await page.send('Emulation.setUserAgentOverride', { userAgent: ua });
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: touch > 0, ...(touch ? { maxTouchPoints: touch } : {}) });
      await page.send('Page.reload');
      await pause(300);
      await online(plain);
      await ask('document.querySelector(".corner").click()');
      await press('CAMERA AND MICROPHONE');
      await until('the steps', () => ask('document.querySelectorAll(".panel ol li").length >= 3'));
      await shot(`steps-${name}`);
      must((await ask('document.querySelector(".panel").scrollWidth <= document.querySelector(".panel").clientWidth')) === true, `${name}: wider than the panel`);
      seen.push(String(await ask('document.querySelectorAll(".panel ol li")[1].textContent')).slice(0, 34));
    }
    must(new Set(seen).size === 5, seen.join(' | '));
    return seen.join(' | ');
  });
  await chrome.close();

  chrome = await browser({ trusts: true, names: ALL });
  await check('trusted since: the plain address leads to the secure page by itself, as the same device', async () => {
    await visit(`${plain}/device`);
    await online(secure);
    must((await row('hall')).device_id === hall && (await clients('Hall')) === 1, 'another device');
    must('cam.access' in (await row('hall')).router.properties, 'no camera');
    must((await ask('document.querySelector(".panel").hidden && document.querySelector(".notice").hidden')) === true, 'something is open on it');
    must(!String(await ask('location.href')).includes('code'), 'the code is still in the address');
    await shot('moved');
  });
  await check('the plain address again: at once to where it is now', async () => {
    await ask('window.before = true');
    await page.send('Page.navigate', { url: `${plain}/device` });
    await until('another page', async () => (await ask('window.before')) === undefined);
    await online(secure);
    must((await row('hall')).device_id === hall && (await clients('Hall')) === 1, 'another device');
  });
  await check('a new device, from the QR code’s link to its camera without a warning', async () => {
    // Another profile's storage: this one has a device already.
    await page.send('Storage.clearDataForOrigin', { origin: plain, storageTypes: 'local_storage' });
    await page.send('Storage.clearDataForOrigin', { origin: secure, storageTypes: 'local_storage' });
    const old = page;
    const t0 = performance.now();
    await visit(`${plain}/device#code=${await code()}&name=Porch%20Cam`);
    await online(secure);
    const ms = Math.round(performance.now() - t0);
    await old.close();
    must((await row('porch-cam')).presence === 'online' && (await clients('Porch Cam')) === 1, 'not a device');
    await ask('document.querySelector(".corner").click()');
    must(!(await ask('/NO MORE WARNINGS/.test(document.querySelector(".panel").textContent)')), 'it offers what is done');
    await press('CAMERA');
    await until('it to be on', async () => (await row('porch-cam')).router.properties['cam.access'] === 'open');
    await shot('porch-panel');
    await press('CLOSE');
    return `online after ${ms} ms`;
  });
  await check('asked to stay at the plain address (#plain), it stays there', async () => {
    const at = page;
    await visit(`${plain}/device#plain`);
    await until('the form', () => ask('!!document.querySelector(".notice form")'));
    await page.send('Page.reload');
    await pause(1200);
    must((await ask('location.origin')) === plain && (await ask('location.hash')) === '', `it is at ${String(await ask('location.href'))}`);
    await page.close();
    page = at;
  });
  await check('the browser keeps the page: the build, and nothing of the hub', async () => {
    await until('the copy', () => ask('caches.keys().then((k) => k.length === 1)'));
    const kept = (await ask('caches.keys().then((k) => caches.open(k[0])).then((c) => c.keys()).then((r) => r.map((x) => new URL(x.url).pathname))')) as string[];
    must(kept.includes('/device') && kept.some((f) => f.endsWith('.wasm')), kept.join(' '));
    must(kept.every((f) => f === '/device' || /^\/device\/(assets\/|mic\.js$|device\.webmanifest$)/.test(f)), kept.join(' '));
    return `${kept.length} files`;
  });
  const id = (await row('porch-cam')).device_id;
  await chrome.close();

  chrome = await browser({ trusts: true, names: ALL });
  await check('the hub is off: the page opens and says so, and is back when the hub is', async () => {
    await hub.halt();
    await visit(`${secure}/device`);
    await until('the words', () => ask('/THE HUB IS AWAY/.test(document.querySelector(".corner").textContent)'));
    await shot('hub-off');
    await hub.start();
    const t0 = performance.now();
    await online(secure, 20_000);
    must((await row('porch-cam')).device_id === id, 'another device');
    return `online ${((performance.now() - t0) / 1000).toFixed(1)} s after the hub's start`;
  });
  await chrome.close();

  chrome = await browser({ trusts: true, names: 'MAP home.test ~NOTFOUND, MAP *.test 127.0.0.1' });
  await check('its name gone, the page opens all the same, and goes on at the hub’s other address', async () => {
    await visit(`${secure}/device`);
    await online(secure);
    must((await ask('fractonica.node.hub')) === other, `over ${String(await ask('fractonica.node.hub'))}`);
    must((await row('porch-cam')).device_id === id && (await row('porch-cam')).presence === 'online', 'another device');
    await ask('document.querySelector(".corner").click()');
    await shot('other-address');
    await press('CLOSE');
  });
  await check('with its camera, and with pictures of the hub’s', async () => {
    await until('it to be open', async () => (await row('porch-cam')).router.properties['cam.access'] === 'open');
    const j = await hub.api.ok<{ status: string; result?: { width: number; height: number } }>('capture_take', { device: 'porch-cam', take: 'photo', from: 'cam', wait_s: 20 });
    must(j.status === 'completed' && j.result!.width >= 640, JSON.stringify(j).slice(0, 300));
    const file = join(profile, 'red.png');
    writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
    await hub.api.ok('screen_show', { device: 'porch-cam', what: 'image', file });
    await until('the picture', () => ask('[...document.querySelectorAll("img")].some((i) => i.complete && i.naturalWidth === 1)'));
    await hub.api.ok('screen_show', { device: 'porch-cam', what: 'clock' });
    return `${j.result!.width} × ${j.result!.height}`;
  });
  await check('removed by its owner there: on to the address that answers, where it can be paired', async () => {
    const { clients: all } = await hub.api.ok<{ clients: { id: string; name: string; revoked?: number }[] }>('client_list');
    await hub.api.ok('client_revoke', { id: all.find((c) => c.name === 'Porch Cam' && !c.revoked)!.id });
    await until('the form there', async () => (await ask('location.origin')) === other && (await ask('!document.querySelector(".notice").hidden && !!document.querySelector(".notice form")')) === true);
  });
  await check('nothing wrong in the browser’s console', async () => {
    const wrong = page.problems().filter((p) => !/ERR_CONNECTION|ERR_FAILED|WebSocket connection|Failed to load resource/i.test(p.text));
    must(wrong.length === 0, wrong.map((p) => p.text).join('\n'));
  });
} finally {
  await chrome!?.close().catch(() => undefined);
  await hub.stop();
  rmSync(profile, { recursive: true, force: true });
}
console.log(bad ? `${bad} wrong` : 'all well');
process.exit(bad ? 1 : 0);
