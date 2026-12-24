// Widgets and an app's screen in a real browser (design screen-s1): a private hub and two of its
// devices in headless Chromes, a page that is a device and the page inside an app (a made-up app: a node here, which hands on what it is
// told). What a person does is done with a mouse and a keyboard; what comes back is what `fr widget` would print. No
// board, no lab hub; the camera and the microphone are Chrome's own made-up ones.
//
//   (cd packages/device-page && node node_modules/vite/bin/vite.js build)      # the page the hub serves
//   node --conditions=@fractonica/source tools/widget-check.ts [--shots <folder>]
//
// tools/device-page-check.ts tries the rest of the page.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WidgetView } from '@fractonica/protocol';
import { encodeMember } from '@fractonica/protocol/gen';

import { createNode, type Instrument, type InstrumentPort } from '../packages/node/src/index.ts';
import { startPrivateHub } from '../tests/sim/lib/private-hub.ts';
import { haveChrome, launchChrome } from './chrome.mjs';
import { grayJpeg } from './fake-camera.ts';
import { startFakePhone } from './fake-phone.ts';

const at = process.argv.indexOf('--shots');
const shots = at >= 0 ? process.argv[at + 1] : undefined;
if (!haveChrome()) {
  console.error('no Chrome on this machine (set CHROME=)');
  process.exit(2);
}
if (shots) {
  mkdirSync(shots, { recursive: true });
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T> | T, ms = 10_000): Promise<NonNullable<T>> {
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
const must = (ok: unknown, why: string): void => {
  if (!ok) {
    throw new Error(why);
  }
};
/** A page that is being loaded may never answer what it was asked: that is a no after 3 s. */
const soon = <T>(p: Promise<T>, what = 'the page to answer'): Promise<T> =>
  new Promise((done, no) => {
    const t = setTimeout(() => no(new Error(`waited 3 s for ${what}`)), 3000);
    p.then(done, no).finally(() => clearTimeout(t));
  });
const same = (a: unknown, b: unknown): void => must(JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} is not ${JSON.stringify(b)}`);

const PHONE = '02cafe000005';
const work = mkdtempSync(join(tmpdir(), 'fr-widget-check-'));
const hub = await startPrivateHub();
await hub.api.ok('network_set', { ssid: 'lab-wifi' }); // without one a hub gives no address
await hub.api.ok('device_enroll', { device_id: PHONE, chip: 'esp32c6', profile: 'pad', alias: 'phone' });
const row0 = await hub.api.ok<{ addr: number; net: number; alias_rev: number }>('device_get', { device: 'phone' });
const phone = await startFakePhone({ mac: PHONE, addr: row0.addr, net: row0.net, alias: 'phone', aliasRev: row0.alias_rev, epoch: 21, hub: hub.node });
const FAKES = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
// One each: Chrome gives a page behind another one no mouse and no picture.
const chromes = await Promise.all([launchChrome({ args: FAKES }), launchChrome({ args: FAKES })]);
type Page = Awaited<ReturnType<(typeof chromes)[0]['open']>>;
const base = `http://127.0.0.1:${Number(hub.lines.findLast((l) => l.event === 'listening')!.client_port)}`;
const pic = join(work, 'sink.jpg');
writeFileSync(pic, grayJpeg(640, 480, (x, y) => ((x + y) * 5) % 256));

let bad = 0;
/** One device with its page: the checks of it go one after another, beside those of the other. */
function on(name: string, page: () => Page) {
  const js = <T = unknown>(e: string) => soon(page().evaluate(e) as Promise<T>, e.slice(0, 80));
  const q = (sel: string) => JSON.stringify(sel);
  const shot = async (what: string) => (shots ? page().screenshot(join(shots, `${name}-${what}.png`)) : undefined);
  /** Where a thing is, once it is there and in sight. */
  const spot = (sel: string, fx = 0.5, fy = 0.5) =>
    until(sel, () =>
      js<[number, number] | null>(`(() => { const e = document.querySelector(${q(sel)}); if (!e || e.closest('[hidden]') || e.disabled) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return r.width ? [r.x + r.width * ${fx}, r.y + r.height * ${fy}] : null; })()`),
    );
  return {
    js,
    shot,
    spot,
    async check(what: string, f: () => Promise<unknown>): Promise<void> {
      const t0 = performance.now();
      try {
        const said = await f();
        console.log(`ok    ${name}: ${what}${typeof said === 'string' ? `: ${said}` : ''}  (${Math.round(performance.now() - t0)} ms)`);
      } catch (e) {
        bad++;
        console.log(`BAD   ${name}: ${what}: ${(e as Error).message}`);
        await shot(`bad-${bad}`);
        const { widgets } = await hub.api.ok<{ widgets: WidgetView[] }>('widget_list', { device: name, state: 'open' });
        for (const w of widgets) {
          await hub.api.ok('widget_end', { widget_id: w.widget_id }); // the next one finds the screen free
        }
      }
    },
    press: async (sel: string, fx?: number, fy?: number) => page().click(...(await spot(sel, fx, fy))),
    async type(sel: string, text: string) {
      await page().click(...(await spot(sel)));
      await page().send('Input.insertText', { text });
    },
    ask: async (widget: Record<string, unknown>, more: Record<string, unknown> = {}) => {
      const w = await hub.api.ok<WidgetView>('widget_show', { device: name, widget, ...more });
      must(w.state === 'shown', `${w.state}: ${w.why}`);
      return w.widget_id;
    },
    text: (sel: string) => js<string>(`[...document.querySelectorAll(${q(sel)})].map((e) => e.textContent).join('|')`),
  };
}
const over = async (id: string) => {
  const w = await hub.api.ok<WidgetView>('widget_wait', { widget_id: id, wait_s: 10 });
  must(w.state !== 'shown' && w.state !== 'waiting', `it is still ${w.state}`);
  return w;
};
const props = async (device: string) => (await hub.api.ok<{ router: { properties: Record<string, unknown> } }>('device_get', { device })).router.properties;
const online = (device: string) => until(`${device} to be online`, async () => (await hub.api.ok<{ presence: string }>('device_get', { device })).presence === 'online', 20_000);

// ---- a page that is a device ----

async function browser(): Promise<void> {
  const { code } = await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] });
  const page = await chromes[0].open(`${base}/device#code=${code}&name=Kitchen`, { width: 390, height: 844, scale: 1 });
  const { js, shot, spot, check, press, type, ask, text } = on('kitchen', () => page);
  await online('kitchen');
  const gone = () => until('it to be gone', () => js('document.querySelector(".wg").hidden'));

  await check('a question: one of several, or typed; the answer is what was pressed', async () => {
    const id = await ask({ from: 'Claude', parts: [{ choice: 'cook', ask: 'What shall we cook?', options: ['Soup', 'Tacos'], other: true }] });
    await until('the hub to know', async () => (await props('kitchen'))['screen.shown'] === 'What shall we cook?');
    await press('.wg-main');
    must(/still open/.test(await until('the words', () => text('.wg-say'))), await text('.wg-say'));
    await type('.wg-options input', 'Pizza');
    await press('.wg-option:nth-child(2)');
    same(await js('document.querySelector(".wg-options input").value'), '');
    await shot('question');
    await press('.wg-main');
    same((await over(id)).answers, { cook: 'Tacos' });
    await gone();
    await until('the clock', async () => (await props('kitchen'))['screen.showing'] === 'clock');
  });

  await check('a form: typed with a keyboard, there again after the page was loaded anew', async () => {
    const id = await ask({ title: 'Workshop', parts: [{ words: 'name', ask: 'Your name' }, { number: 'n', ask: 'How many of you?', min: 1, max: 5, start: 2 }, { switch: 'again', ask: 'Again?', start: true }, { scale: 'pace', min: 0, max: 100 }, { words: 'more', optional: true }] });
    await type('[data-part=words] input', 'Ada');
    await press('[data-part=number] button:last-of-type');
    await until('the hub to have it', async () => JSON.stringify((await hub.api.ok<WidgetView>('widget_get', { widget_id: id })).answers) === '{"name":"Ada","n":3}');
    await page.send('Page.reload');
    await until('it to be there again', () => js('document.querySelector("[data-part=words] input")?.value === "Ada" && document.querySelector("[data-part=number] input").value === "3"'));
    await type('[data-part=number] input', '0'); // 30, or 03
    await press('.wg-main');
    must(/from 1 to 5/.test(await until('the words', () => text('.wg-say'))), await text('.wg-say'));
    await js('document.querySelector("[data-part=number] input").value = ""');
    await type('[data-part=number] input', '4');
    await page.key('Enter');
    same((await over(id)).answers, { name: 'Ada', n: 4, again: true, pace: 50 });
    await gone();
  });

  await check('pages: one is there only for some answers, and BACK goes back', async () => {
    const id = await ask({ pages: [{ parts: [{ buttons: 'drink', ask: 'Tea or coffee?', options: ['Tea', 'Coffee'] }] }, { if: { drink: 'Tea' }, parts: [{ switch: 'milk', ask: 'With milk?' }] }, { parts: [{ text: 'Thank you.' }] }] });
    await press('.wg-big:nth-child(1)');
    await until('the page about milk', () => js('!!document.querySelector("[data-part=switch]")'));
    same(await js('document.querySelectorAll(".wg-beads span").length'), 3);
    await press('footer .bare');
    await until('the first', () => js('!!document.querySelector("[data-part=buttons]")'));
    await press('.wg-big:nth-child(2)');
    await until('the last', async () => /Thank you/.test(await text('.wg-body')));
    await press('.wg-main');
    same((await over(id)).answers, { drink: 'Coffee' });
    await gone();
  });

  await check('a quiz: CHECK says how it went, the end how all of it did', async () => {
    const id = await ask({ title: 'Planets', quiz: 'each', thanks: 'Well played.', pages: [{ parts: [{ choice: 'day', ask: 'The shortest day?', options: ['Mars', 'Jupiter'], right: 'Jupiter', because: 'Under ten hours.' }] }, { parts: [{ words: 'moon', ask: 'Its largest moon?', right: 'Ganymede' }] }] });
    must(!(await js<string>('document.body.innerHTML')).includes('Under ten hours'), 'the answer is in the page already');
    await press('.wg-option:nth-child(1)');
    same(await text('.wg-main'), 'CHECK');
    await press('.wg-main');
    must(/Under ten hours/.test(await until('the verdict', () => text('.wg-verdict'))), await text('.wg-verdict'));
    await shot('quiz');
    same(await text('.wg-main'), 'NEXT');
    await press('.wg-main');
    await type('[data-part=words] input', ' ganymede ');
    await press('.wg-main');
    must(/RIGHT/.test(await until('the verdict', () => text('.wg-verdict'))), await text('.wg-verdict'));
    await press('.wg-main');
    await until('the end', async () => /1 of 2/.test(await text('.wg-value')) && /Well played/.test(await text('.wg-body')));
    await shot('quiz-end');
    await press('.wg-main');
    same((await over(id)).quiz, { right: 1, of: 2, answers: { day: false, moon: true } });
    await gone();
  });
  await check('a quiz that tells at the end: each question with what was right', async () => {
    const id = await ask({ quiz: 'end', parts: [{ choice: 'a', ask: 'One?', options: ['x', 'y'], right: 'x' }, { number: 'b', ask: 'Two?', right: 2 }] });
    await press('.wg-option:nth-child(2)');
    await type('[data-part=number] input', '2');
    await press('.wg-main');
    await until('the list', () => js('document.querySelectorAll(".wg-results li").length === 2'));
    must(/The answer: x/.test(await text('.wg-results')), await text('.wg-results'));
    await shot('quiz-list');
    await press('.wg-main');
    await over(id);
    await gone();
  });

  await check('a photo from a file, seen before it is given, and the file is with the hub', async () => {
    const id = await ask({ parts: [{ photo: 'fridge', ask: 'Show me the fridge' }] });
    await spot('.wg-tools');
    const { root } = (await page.send('DOM.getDocument')) as { root: { nodeId: number } };
    const { nodeId } = (await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.wg input[type=file]' })) as { nodeId: number };
    await page.send('DOM.setFileInputFiles', { nodeId, files: [pic] });
    await until('the picture', () => js('document.querySelector(".wg-given img")?.naturalWidth === 640'));
    await shot('photo');
    await press('.wg-main');
    const f = ((await over(id)).answers!.fridge as { file: string; name: string; type: string }[])[0]!;
    same([f.name, f.type, readFileSync(f.file).equals(readFileSync(pic))], ['sink.jpg', 'image/jpeg', true]);
    await gone();
  });
  await check('a photo with the page’s own camera', async () => {
    const id = await ask({ parts: [{ photo: 'me' }] });
    await press('.wg-tools button');
    await until('a look through it', () => js('document.querySelector(".wg-lens")?.videoWidth > 0'));
    await shot('lens');
    await press('.wg-tools button');
    await until('the picture', () => js('document.querySelector(".wg-given img")?.naturalWidth > 100'));
    await press('.wg-main');
    const f = ((await over(id)).answers!.me as { file: string }[])[0]!;
    must(readFileSync(f.file).subarray(0, 2).toString('hex') === 'ffd8', 'no JPEG');
    await gone();
  });
  await check('a voice: recorded, heard again, given', async () => {
    const id = await ask({ parts: [{ audio: 'say', ask: 'Tell me' }] });
    await press('.wg-tools button');
    await pause(1500);
    await shot('voice');
    await press('.wg-tools button');
    await until('its player', () => js('document.querySelectorAll(".wg-tools button").length > 1'));
    await shot('voice-done');
    await press('.wg-main');
    const f = ((await over(id)).answers!.say as { file: string; type: string; size: number }[])[0]!;
    must(/^audio\//.test(f.type) && statSync(f.file).size > 500, JSON.stringify(f));
    await gone();
    return `${f.type}, ${f.size} bytes`;
  });
  await check('a voice whose microphone goes: it stops counting, and what was said is there', async () => {
    const id = await ask({ parts: [{ audio: 'say' }] });
    await js('(() => { const d = navigator.mediaDevices, was = d.getUserMedia.bind(d); d.getUserMedia = async (c) => (window.ear = await was(c)); })()');
    await press('.wg-tools button');
    await until('it to count', async () => /^Listening/.test(await text('[data-part=audio] .wg-quiet')));
    await pause(700);
    await js('window.ear.getTracks().forEach((t) => t.stop())');
    await until('its player', () => js('document.querySelectorAll(".wg-tools button").length > 1'));
    must(!/Listening/.test(await text('[data-part=audio] .wg-quiet')), 'it counts on');
    await press('.wg-main');
    must(((await over(id)).answers!.say as { size: number }[])[0]!.size > 500, 'nothing in it');
    await gone();
  });

  await check('an order, dragged and moved by keys; a place in a picture; a drawing', async () => {
    const id = await ask({ pages: [{ parts: [{ order: 'o', items: ['a', 'b', 'c'] }] }, { parts: [{ point: 'leak', image: pic }] }, { parts: [{ sketch: 'plan' }] }] });
    const [x, y] = await spot('.wg-order li:nth-child(1)');
    const [, y3] = await spot('.wg-order li:nth-child(3)');
    await page.drag(x, y, x, y3 + 12, 12);
    same(await text('.wg-order li span'), 'b|c|a');
    await js('document.querySelector(".wg-order li:nth-child(1) .wg-grip").focus()');
    await page.key('ArrowDown');
    same(await text('.wg-order li span'), 'c|b|a');
    await press('.wg-main');
    await until('the picture', () => js('document.querySelector(".wg-picture img")?.naturalWidth > 0'));
    await press('.wg-picture img', 0.25, 0.75);
    await shot('point');
    await press('.wg-main');
    const [sx, sy] = await spot('.wg-sheet', 0.3, 0.3);
    await page.drag(sx, sy, sx + 90, sy + 60);
    await shot('sketch');
    await press('.wg-main');
    const a = (await over(id)).answers! as { o: string[]; leak: { x: number; y: number }; plan: { file: string }[] };
    same(a.o, ['c', 'b', 'a']);
    must(Math.abs(a.leak.x - 0.25) < 0.01 && Math.abs(a.leak.y - 0.75) < 0.01, JSON.stringify(a.leak));
    must(readFileSync(a.plan[0]!.file).subarray(1, 4).toString() === 'PNG', 'no PNG');
    await gone();
  });

  await check('a page of one’s own says something, then answers; it cannot reach the page around it', async () => {
    const id = await ask({
      title: 'Own',
      html: `<body><button id=b style="position:absolute;left:20px;top:20px;width:200px;height:80px">Go</button><script>
        let seen = 'shut out'; try { seen = parent.document.title } catch {} try { seen = localStorage.length } catch {}
        fractonica.say({ seen }); b.onclick = () => fractonica.answer({ picked: 'here' });</script>`,
    });
    const said = await hub.api.ok<WidgetView>('widget_wait', { widget_id: id, wait_s: 10, said: 0 });
    same(said.said, [{ seen: 'shut out' }]);
    await pause(200);
    await shot('own');
    await press('.wg iframe', 100 / 390, 0.075);
    same((await over(id)).answers, { picked: 'here' });
    await gone();
  });

  await check('NOT NOW is told; taken off by the hub it is gone; what it lay on is there', async () => {
    await hub.api.ok('screen_show', { device: 'kitchen', what: 'text', value: 'under it' });
    const a = await ask({ parts: [{ words: 'a' }] });
    const b = await hub.api.ok<WidgetView>('widget_show', { device: 'kitchen', widget: { title: 'Two', parts: [{ words: 'b' }] } });
    same(b.state, 'waiting');
    await press('footer .bare');
    same((await over(a)).state, 'declined');
    await until('the second', async () => /Two/.test(await text('.wg-body')));
    await hub.api.ok('widget_end', { widget_id: b.widget_id });
    await gone();
    same(await text('.say'), 'under it');
    await until('the hub to know', async () => (await props('kitchen'))['screen.shown'] === 'under it');
  });
  await check('an infographic: nothing to answer, CLOSE is enough', async () => {
    const id = await ask({ title: 'Boards', parts: [{ value: 2, means: 'are low' }, { chart: 'bars', across: ['a', 'b'], values: [4, 3] }, { chart: 'lines', across: ['a', 'b', 'c'], values: [1, 3, 2] }, { drawing: '<svg viewBox="0 0 10 10"><circle cx=5 cy=5 r=4 /></svg>' }, { clock: 'reading' }] });
    same(await text('.wg-main'), 'CLOSE');
    must(!(await text('.wg-body')).includes('cannot be shown'), 'a part was not drawn');
    await press('.wg-main');
    same((await over(id)).answers, undefined);
    await gone();
  });
  await check('each clock face by its name, and the last one stays the clock', async () => {
    for (const face of ['reading', 'earth-phase', 'instrument']) {
      await hub.api.ok('screen_show', { device: 'kitchen', what: 'clock', value: face });
      must((await js('document.querySelector(".clock").dataset.face')) === face, `it shows ${await js<string>('document.querySelector(".clock").dataset.face')}`);
      await pause(250);
      await shot(`clock-${face}`);
    }
    await hub.api.ok('screen_show', { device: 'kitchen', what: 'clock', value: 'reading' });
    await page.send('Page.reload');
    await until('the same face', () => js('document.querySelector(".clock")?.dataset.face === "reading"'));
  });
  await check('nothing wrong in the browser’s console', async () => {
    const wrong = page.problems().filter((p) => !/AudioContext|400|409/.test(p.text));
    must(wrong.length === 0, wrong.map((p) => p.text).join('\n'));
  });
}

// ---- the page inside an app ----

async function app(): Promise<void> {
  const kept = new Map<string, string>();
  let page: Page;
  let port!: InstrumentPort;
  let last = 'clock';
  const heard: Record<string, unknown>[] = [];
  const said = (t: string) => heard.filter((m) => m.t === t);
  const js = (e: string) => soon(page.evaluate(e), e.slice(0, 80)) as Promise<never>;
  // What an app does (spec 13 §13.13): a `show` goes to the page, its answer back as `showed`; what the page tells is
  // what the hub hears.
  const scr: Instrument = {
    cap: 'fr.display',
    traits: { width: 375, height: 667, color: 'rgb565', page: true, touch: true, lent: true },
    properties: () => ({ showing: last, shown: '', access: 'open' }),
    attach: (p) => void (port = p),
    command: (_name, a) => {
      void page.evaluate(`fractonicaScreen.show(${JSON.stringify(a)})`).then((r: { how: string }) => port.event('showed', { ref: a.ref, how: r.how }));
    },
  };
  const node = createNode({ hub: base, name: 'iPhone', storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) }, instruments: { screen: scr } });
  await node.pair((await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code);
  const token = (JSON.parse(kept.get('fractonica.node')!) as { token: string }).token;
  const { key } = (await (await fetch(`${base}/v1/me/screen`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).json()) as { key: string };
  page = await chromes[1].open('about:blank', { width: 375, height: 667, scale: 1 });
  await page.send('Runtime.addBinding', { name: 'tellApp' });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.told = []; window.webkit = { messageHandlers: { fractonica: { postMessage(m) { window.told.push(m); } } } };' });
  await page.send('Page.navigate', { url: `${base}/device#screen=${key}` });
  const listen = setInterval(() => {
    void js('(window.told ?? []).splice(0)')
      .then((all: Record<string, unknown>[]) => {
        heard.push(...all);
        const now = all.filter((m) => m.t === 'showing').at(-1);
        if (now) {
          last = String(now.what);
          port.changed('showing', now.what);
          port.changed('shown', now.words);
        }
      })
      .catch(() => undefined);
  }, 40);
  const name = node.alias!;
  const { shot, check, press, ask, text } = on(name, () => page);
  const show = (input: Record<string, unknown>) => hub.api.ok('screen_show', { device: name, ...input });

  await check('it is ready, shows the clock, and its key is not in the address', async () => {
    await until('ready', () => said('ready').length === 1);
    same(said('ready')[0], { t: 'ready', v: 1 });
    must(!(await js('location.href') as string).includes('fs_'), 'the key is in the address');
    must(await js('!document.querySelector(".corner")?.offsetParent && !document.querySelector(".start")?.offsetParent'), 'it has a corner or START of its own');
    node.start();
    await online(name);
    await shot('clock');
  });
  await check('a text, a picture, a board’s values, a camera live: up when they are there, and the hub hears what', async () => {
    await show({ what: 'text', value: 'Dinner', color: 'FFD000', emoji: '🍲' });
    same(await text('.say'), 'Dinner');
    await until('the hub to know', async () => (await props(name))['screen.shown'] === 'Dinner');
    await show({ what: 'image', file: pic });
    same(await js('document.querySelector("img.full").naturalWidth'), 640);
    const e = encodeMember('fr.battery', 'state', 'mv', { mv: 3990 });
    phone.phone.node.state(1, 1, e.ok ? e.value : new Uint8Array(0));
    await show({ what: 'view', value: 'phone/battery' });
    await until('its values', () => js('document.querySelectorAll(".values dd").length > 0'));
    await shot('values');
    await show({ what: 'view', value: 'phone/back' });
    await until('its picture', () => js('document.querySelector("canvas.full[data-had]")?.width === 720'));
    const broken = join(work, 'broken.png');
    writeFileSync(broken, 'not a picture');
    const r = await hub.api.call('screen_show', { device: name, what: 'image', file: broken });
    must(!r.ok && r.error?.code === 'CAPABILITY_UNSUPPORTED', JSON.stringify(r));
    await show({ what: 'clock', value: 'earth-phase' });
    await until('the hub to know', async () => (await props(name))['screen.showing'] === 'clock');
    await shot('earth-phase');
  });
  await check('a finger on the clock is told, down and up', async () => {
    await page.click(180, 600);
    await until('both', () => said('press').length === 2);
    same(said('press').map((m) => m.down), [true, false]);
  });
  await check('a question, answered; and a voice, recorded by the app', async () => {
    const id = await ask({ parts: [{ audio: 'say', ask: 'Tell me' }, { switch: 'ok', ask: 'Fine?' }] });
    await press('.wg-tools button');
    const start = await until('the app to be asked', () => said('voice')[0]);
    same(start.do, 'start');
    await pause(500);
    await press('.wg-tools button');
    await until('the app to be asked again', () => said('voice').length === 2);
    const bytes = Buffer.from('a voice'.repeat(40));
    await js(`fractonicaScreen.voice(${String(start.id)}, { type: 'audio/mp4', base64: '${bytes.toString('base64')}', ms: 900 })`);
    await until('its player', () => js('document.querySelectorAll(".wg-tools button").length > 1'));
    await press('.wg-main');
    const f = ((await over(id)).answers!.say as { file: string; type: string }[])[0]!;
    same([f.type, readFileSync(f.file).equals(bytes), f.file.endsWith('.m4a')], ['audio/mp4', true, true]);
    must(said('press').length === 2, 'a press on a question was a press of the button');
  });
  const counter = async () => (await text('[data-part=audio] .wg-quiet')).replaceAll('|', '');
  const voices = (what: string) => said('voice').filter((m) => m.do === what);
  const hand = (n: unknown, words: string) => js(`fractonicaScreen.voice(${String(n)}, { type: 'audio/mp4', base64: '${Buffer.from(words).toString('base64')}', ms: 600000 })`);
  await check('a voice: it counts from when the app records, and stops by itself when the app does', async () => {
    const id = await ask({ parts: [{ audio: 'say', ask: 'Tell me' }] });
    const before = voices('start').length;
    await press('.wg-tools button');
    const { id: n } = await until('the app to be asked', () => voices('start')[before]);
    await js(`fractonicaScreen.recording(${String(n)}, 'wait')`);
    await pause(900);
    same(await counter(), ''); // iOS asks the person
    await js(`fractonicaScreen.recording(${String(n)}, 'runs')`);
    must(/^Listening/.test(await until('it to count', counter)), await counter());
    await shot('app-voice');
    const stops = voices('stop').length;
    await js(`fractonicaScreen.recording(${String(n)}, 'over')`);
    await until('the page to ask for it', () => voices('stop').length === stops + 1);
    await hand(n, 'ten minutes');
    await until('its player', () => js('document.querySelectorAll(".wg-tools button").length > 1'));
    must(!/Listening/.test(await counter()), await counter());
    await press('.wg-main');
    const f = ((await over(id)).answers!.say as { file: string }[])[0]!;
    same(readFileSync(f.file).toString(), 'ten minutes');
  });
  await check('a voice the person does not allow: at once, and after the page took it for one that runs', async () => {
    const id = await ask({ parts: [{ audio: 'say', optional: true }] });
    for (const late of [false, true]) {
      const before = voices('start').length;
      await press('.wg-tools button');
      const { id: n } = await until('the app to be asked', () => voices('start')[before]);
      if (late) {
        await until('it to count', async () => /^Listening/.test(await counter()));
      } else {
        await js(`fractonicaScreen.recording(${String(n)}, 'wait')`);
      }
      await js(`fractonicaScreen.voice(${String(n)}, null)`);
      await until('the words', async () => /microphone did not open/.test(await text('[data-part=audio]')));
      must(!/Listening/.test(await counter()), await counter());
    }
    await hub.api.ok('widget_end', { widget_id: id });
  });
  await check('a question that goes while the person is asked for the microphone: nothing is recorded', async () => {
    const id = await ask({ parts: [{ audio: 'say' }] });
    const before = voices('start').length;
    await press('.wg-tools button');
    const { id: n } = await until('the app to be asked', () => voices('start')[before]);
    await js(`fractonicaScreen.recording(${String(n)}, 'wait')`);
    await hub.api.ok('widget_end', { widget_id: id });
    await until('it to be gone', () => js('document.querySelector(".wg").hidden'));
    await js(`fractonicaScreen.recording(${String(n)}, 'runs')`);
    await until('the app to be told', () => voices('drop').some((m) => m.id === n));
  });
  await check('closed by the app: declined, and the clock is there', async () => {
    const id = await ask({ parts: [{ words: 'a' }] });
    await show({ what: 'text', value: 'behind' }).catch(() => undefined);
    await js('fractonicaScreen.close()');
    same((await over(id)).state, 'declined');
    await until('the clock', async () => (await props(name))['screen.showing'] === 'clock');
  });
  await check('loaded anew it is ready again and shows what it showed', async () => {
    await show({ what: 'text', value: 'still here' });
    await page.send('Page.reload');
    await until('ready again', () => said('ready').length === 2);
    await until('the text', async () => (await text('.say')) === 'still here');
    await js('(fractonicaScreen.bare(true), fractonicaScreen.earth(true), 1)');
  });
  await check('its app gone from the hub, it asks for another key', async () => {
    const { clients } = await hub.api.ok<{ clients: { id: string; node?: { device_id: string } | null }[] }>('client_list');
    await hub.api.ok('client_revoke', { id: clients.find((c) => c.node?.device_id === node.deviceId)!.id });
    await js('fractonicaScreen.show({ what: "widget", show_id: 5 })');
    await until('the word', () => said('key').length > 0);
  });
  await check('nothing wrong in the browser’s console', async () => {
    const wrong = page.problems().filter((p) => !/AudioContext|401|404|broken|favicon/.test(p.text));
    must(wrong.length === 0, wrong.map((p) => p.text).join('\n'));
  });
  clearInterval(listen);
  node.stop();
}

// Whatever hangs: the run is over in time, and leaves nothing behind.
setTimeout(() => {
  console.log('BAD   not done after 100 s');
  void Promise.allSettled([...chromes.map((c) => c.close()), hub.stop()]).then(() => process.exit(1));
}, 100_000).unref();
try {
  const from = (await hub.api.ok<{ cursor: string }>('events_read', { max_events: 1 })).cursor;
  for (const r of await Promise.allSettled([browser(), app()])) {
    if (r.status === 'rejected') {
      bad++;
      console.log(`BAD   ${(r.reason as Error).stack}`);
    }
  }
  const { events } = await hub.api.ok<{ events: { type: string; alias?: string; fields?: Record<string, unknown> }[] }>('events_read', { since: from, max_events: 1000 });
  console.log(`went offline: ${events.filter((e) => e.type === 'device.offline').map((e) => `${e.alias} (${String(e.fields?.reason)})`).join(', ') || 'never'}`);
} finally {
  await Promise.all(chromes.map((c) => c.close()));
  await phone.stop().catch(() => {});
  await hub.stop();
  rmSync(work, { recursive: true, force: true });
}
console.log(bad ? `${bad} wrong` : 'all well');
process.exit(bad ? 1 : 0);
