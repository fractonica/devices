// `fr widget` and `fr ask` (design screen-s1 D5): what a question becomes, how a description is read from a file, what
// is printed; and one question asked with the real `fr` of a real hub, answered as its page does.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { checkWidget, PART_NAMES } from '@fractonica/protocol';

import { createNode, type InstrumentPort, type NodeStorage, screen } from '../../node/src/index.ts';
import { startPrivateHub } from '../../../tests/sim/lib/private-hub.ts';
import { answerText, askPart, partsText, readWidget, renderWidget, renderWidgets, wholePaths } from '../src/widget.ts';

const dir = mkdtempSync(join(tmpdir(), 'fr-widget-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('every example in the manual and in the skill for agents is a good one', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  let n = 0;
  for (const file of ['docs/user-manual.md', 'plugin/skills/screens/SKILL.md']) {
    for (const [, json] of readFileSync(join(root, file), 'utf8').matchAll(/^```json\n([\s\S]*?)^```$/gm)) {
      const v = JSON.parse(json!) as Record<string, unknown>;
      if (v.parts || v.pages) {
        expect(checkWidget(v), `${file}: ${json!}`).toHaveProperty('widget');
        n++;
      }
    }
  }
  expect(n).toBeGreaterThanOrEqual(5);
});

describe('fr ask', () => {
  it('each kind of question is one part, and a good one', () => {
    const q = 'What?';
    const all = [
      [{}, { words: 'answer', ask: q }],
      [{ options: 'Soup, Tacos' }, { buttons: 'answer', ask: q, options: ['Soup', 'Tacos'] }],
      [{ options: 'a,b,c,d,e' }, { choice: 'answer', ask: q, options: ['a', 'b', 'c', 'd', 'e'] }],
      [{ options: 'a,b', many: true, other: true }, { choice: 'answer', ask: q, options: ['a', 'b'], many: true, other: true }],
      [{ yesNo: true }, { buttons: 'answer', ask: q, options: ['Yes', 'No'] }],
      [{ number: true, min: 1, max: 9 }, { number: 'answer', ask: q, min: 1, max: 9 }],
      [{ photo: true }, { photo: 'answer', ask: q }],
      [{ film: true }, { film: 'answer', ask: q }],
      [{ voice: true }, { audio: 'answer', ask: q }],
      [{ file: true }, { file: 'answer', ask: q }],
      [{ sketch: true }, { sketch: 'answer', ask: q }],
    ] as const;
    for (const [o, part] of all) {
      expect(askPart(q, o)).toEqual(part);
      expect(checkWidget({ parts: [part] })).toHaveProperty('widget');
    }
    expect(() => askPart(q, { photo: true, voice: true })).toThrow(/one kind of answer/);
    expect(() => askPart(q, { many: true })).toThrow(/go with --options/);
  });

  it('prints the answer alone', () => {
    expect([answerText('Tacos'), answerText(2.5), answerText(false), answerText(['a', 'b'])]).toEqual(['Tacos', '2.5', 'false', 'a\nb']);
    expect(answerText([{ file: '/x/photo-1.jpg', name: 'IMG', type: 'image/jpeg', size: 4 }])).toBe('/x/photo-1.jpg');
    expect(answerText({ x: 0.5, y: 1 })).toBe('{"x":0.5,"y":1}');
  });
});

describe('fr widget', () => {
  it('reads a description with files beside it, or a page of one\'s own', () => {
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ parts: [{ image: 'pics/a.png' }, { image: 'entry:e1' }, { row: [{ sound: '/s.wav' }, { point: 'p', image: 'b.png' }] }, { choice: 'c', options: [{ name: 'x', image: 'c.png' }, 'y'] }] }));
    expect(readWidget(join(dir, 'a.json'))).toEqual({
      parts: [{ image: join(dir, 'pics/a.png') }, { image: 'entry:e1' }, { row: [{ sound: '/s.wav' }, { point: 'p', image: join(dir, 'b.png') }] }, { choice: 'c', options: [{ name: 'x', image: join(dir, 'c.png') }, 'y'] }],
    });
    writeFileSync(join(dir, 'b.html'), '<html><head><title> Map </title></head></html>');
    expect(readWidget(join(dir, 'b.html'))).toEqual({ title: 'Map', html: '<html><head><title> Map </title></head></html>' });
    expect(readWidget('-', () => '<!doctype html><p>x')).toEqual({ html: '<!doctype html><p>x' });
    expect(() => readWidget('-', () => '[1]')).toThrow(/one JSON object/);
    // What is no file stays as it is: an answer's right value, a condition.
    expect(wholePaths({ if: { image: 'yes' }, parts: [{ words: 'a', right: 'image' }] }, '/d')).toEqual({ if: { image: 'yes' }, parts: [{ words: 'a', right: 'image' }] });
  });

  it('tells every part with an example, and one with its fields', () => {
    const all = partsText();
    for (const n of PART_NAMES) {
      expect(all).toMatch(new RegExp(`^ {2}${n} +\\S`, 'm'));
    }
    expect(partsText('number')).toMatch(/^number: [^]*\n {2}min\n[^]*\n\{"number":/);
  });

  it('says how one stands, its answers, and how a quiz went', () => {
    const w = { widget_id: 'w_0a1b2c3d', title: 'Dinner', alias: 'kitchen', state: 'answered', answers: { cook: 'Tacos', note: 'two\nlines' }, quiz: { right: 1, of: 2, answers: { cook: false } }, entry: 'feed:w_0a1b2c3d' };
    expect(renderWidget(w)).toBe('w_0a1b2c3d "Dinner" on kitchen was answered\n  cook  Tacos  (wrong)\n  note  two\n        lines\n  1 of 2 right\n  in the Feed as feed:w_0a1b2c3d');
    expect(renderWidget({ widget_id: 'w_1', alias: 'kitchen', state: 'waiting', why: 'the device is away' })).toBe('w_1 on kitchen waits to be shown: the device is away');
    expect(renderWidgets([])).toBe('no widgets');
  });
});

describe('one question with the real fr', { timeout: 60_000 }, () => {
  it('waits, prints the answer and ends well; NOT NOW ends otherwise; Ctrl+C takes the question off', async () => {
    const hub = await startPrivateHub();
    const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'fr.mjs');
    const fr = (...args: string[]) => {
      const p = spawn(process.execPath, [BIN, ...args], { cwd: dir, env: { ...process.env, FR_HUB: hub.url, FR_HOME: join(dir, 'home') } });
      let [out, err] = ['', ''];
      p.stdout.on('data', (b) => (out += b));
      p.stderr.on('data', (b) => (err += b));
      return { p, done: new Promise<{ code: number | null; out: string; err: string }>((r) => p.on('close', (code) => r({ code, out, err }))) };
    };
    const kept = new Map<string, string>();
    const storage: NodeStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) };
    let came: ((n: number) => void) | null = null;
    let port!: InstrumentPort;
    const asked: number[] = [];
    const scr = screen({
      width: 390,
      height: 844,
      show: () => undefined,
      widget: async (n, p) => {
        port = p;
        if (came) {
          came(n);
          came = null;
        } else {
          asked.push(n);
        }
        return n ? 'question' : '';
      },
    });
    const next = () => (asked.length ? Promise.resolve(asked.shift()!) : new Promise<number>((r) => (came = r)));
    const end = async (n: number, body: object) => {
      const r = await port.fetch(`/v1/node/widget/${n}/end`, { method: 'POST', body: JSON.stringify(body) });
      expect(r.status).toBe(200);
      scr.widgetGone(n);
    };
    const at = `http://127.0.0.1:${Number(hub.lines.findLast((l) => l.event === 'listening')!.client_port)}`;
    const node = createNode({ hub: at, name: 'Kitchen', storage, instruments: { screen: scr } });
    try {
      await hub.api.ok('network_set', { ssid: 'lab-wifi' });
      await node.pair((await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code);
      node.start();
      while ((await hub.api.ok<{ presence: string }>('device_get', { device: 'kitchen' })).presence !== 'online') {
        await new Promise((r) => setTimeout(r, 50));
      }
      const a = fr('ask', 'kitchen', 'What', 'shall', 'we', 'cook?', '--options', 'Soup,Tacos');
      const n = await next();
      const told = (await (await port.fetch(`/v1/node/widget/${n}`)).json()) as { pages: unknown };
      expect(told.pages).toEqual([{ parts: [{ buttons: 'answer', ask: 'What shall we cook?', options: ['Soup', 'Tacos'] }] }]);
      await end(n, { how: 'answered', answers: { answer: 'Tacos' } });
      expect(await a.done).toEqual({ code: 0, out: 'Tacos\n', err: '' });

      const b = fr('ask', 'kitchen', 'Really?', '--yes-no');
      await end(await next(), { how: 'declined' });
      expect(await b.done).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/was put aside \(NOT NOW\)/) });

      const c = fr('ask', 'kitchen', 'Still there?');
      expect(await next()).toBeGreaterThan(0);
      c.p.kill('SIGINT');
      expect(await next()).toBe(0);
      expect((await c.done).code).toBe(130);

      writeFileSync(join(dir, 'bad.json'), '{"parts":[{"chose":"x"}]}');
      expect(await fr('widget', 'check', 'bad.json').done).toMatchObject({ code: expect.any(Number), err: expect.stringMatching(/parts\[0\]: "chose" is no part/) });
    } finally {
      node.stop();
      await hub.stop();
    }
  });
});
