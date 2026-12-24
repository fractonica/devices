// A hub for the flow suites (flow-*.test.ts): the web rig's stores and jobs, a record store, the temporal core, and
// three boards whose firmware is a manifest on disk: `pad` (a button and a light), `desk` (a cell and a buzzer) and
// `cam` (a camera). Commands are written down and answered here; events and values are published as the router does.
// The clock is Date's, so vitest's fake timers move the whole rig.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { findOp } from '@fractonica/protocol';
import { CATALOG, decodeMember, findCap, STATUS } from '@fractonica/protocol/gen';
import { loadCore } from '@fractonica/time';

import type { HubContext } from '../src/context.ts';
import { flowClock, type FlowClock } from '../src/flow/clock.ts';
import { createFlows, type Flows } from '../src/flow/engine.ts';
import { HANDLERS } from '../src/ops.ts';
import { nowUs } from '../src/ring.ts';
import { openBlobs } from '../src/records/blobs.ts';
import type { StoredRecord } from '../src/records/record.ts';
import { openStore, type RecordStore } from '../src/records/store.ts';
import { testFx } from './records-util.ts';
import { device, webRig, type WebRig } from './web-rig.ts';

export const PAD = 'a0b1c2d3e401';
export const DESK = 'a0b1c2d3e402';
export const CAM = 'a0b1c2d3e403';
/** Only with `sensors`: a phone with an fr.sensor, `air`. */
export const POCKET = 'a0b1c2d3e404';
const CAPS: Record<string, [name: string, cap: string][]> = {
  [PAD]: [['button', 'fr.button'], ['light', 'fr.led']],
  [DESK]: [['cell', 'fr.battery'], ['buzzer', 'fr.buzzer']],
  [CAM]: [['cam', 'fr.camera']],
  [POCKET]: [['air', 'fr.sensor']],
};
const ALIAS: Record<string, string> = { [PAD]: 'pad', [DESK]: 'desk', [CAM]: 'cam', [POCKET]: 'pocket' };

export interface Sent {
  to: string;
  command: string;
  args: Record<string, unknown>;
}

export interface FlowRig extends Omit<WebRig, 'close'> {
  flows: Flows;
  clock: FlowClock;
  records: RecordStore;
  /** Commands that reached a board, in order. */
  sent: Sent[];
  /** Answers instead of `ok`, by `<instance>.<command>`; a promise makes the board slow. */
  answer: Map<string, () => number | Promise<number>>;
  op<T = any>(name: string, input?: Record<string, unknown>): Promise<T>;
  /** The board's button does something. */
  press(gesture?: string, fields?: Record<string, unknown>, ageUs?: number): void;
  /** A property says a value. */
  say(device: string, instance: string, member: string, value: unknown): void;
  comes(device: string): void;
  goes(device: string): void;
  entries(): StoredRecord[];
  /** The hub process stops and another begins on the same files. */
  restart(whileOff?: () => void | Promise<void>): Promise<void>;
  close(): Promise<void>;
}

export async function flowRig(o: { sensors?: boolean } = {}): Promise<FlowRig> {
  const boards = Object.keys(CAPS).filter((id) => o.sensors || id !== POCKET);
  const web = webRig({ devices: boards.map((id) => device(id, ALIAS[id], { fw_id: id.repeat(5).slice(0, 64) })) });
  const { db, dir, hub, presence, events } = web;
  for (const [id, list] of Object.entries(CAPS).filter(([id]) => boards.includes(id))) {
    const fw = id.repeat(5).slice(0, 64);
    const caps = list.map(([name, cap], i) => ({ name, port: i + 1, cap, cap_id: CATALOG.capabilities.find((c) => c.name === cap)!.id, driver: 'x', version: '1.0', config: {} }));
    const file = join(dir, `${id}.json`);
    const none = '';
    writeFileSync(
      file,
      JSON.stringify({
        schema: 'fractonica.artifact/1', build_id: id, app: 'node', profile: 'test', build_type: 'debug', board: 'test', target: 'esp32c6', chip_id: 13, part_profile: none, version: '1', source_dir: none,
        git: { sha: none, dirty: false }, idf: { version: none, commit: none }, fw_id: fw, elf_sha256: none, size: 1, built_at: '2026-10-01T00:00:00Z', flash: { mode: none, freq: none, size: none, files: [] }, partitions: [], caps,
      }),
    );
    db.prepare('INSERT INTO artifacts (build_id, source_dir, profile, build_type, fw_id, built_at, manifest_path) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, '', 'test', 'debug', fw, '2026-10-01', file);
  }
  mkdirSync(join(dir, 'records'));
  const records = openStore(join(dir, 'records'), { fx: await testFx() });
  const blobs = openBlobs(join(dir, 'records'));
  const clock = flowClock(await loadCore());
  const values = new Map<string, Record<string, unknown>>();
  const sent: Sent[] = [];
  const answer: FlowRig['answer'] = new Map();
  Object.assign(hub, {
    records: { store: () => records, blobs: () => blobs, status: () => ({ state: 'open' }) },
    peers: { holder: () => undefined, lastHolder: () => undefined, events: { properties: (id: string) => values.get(id) ?? null }, registry: { flush: () => undefined }, hubs: () => [] },
  });
  Object.assign(hub.router, {
    sendCommand: async (id: string, port: number, cmdId: number, args: Uint8Array) => {
      const [name, cap] = CAPS[id][port - 1];
      const command = findCap(cap)!.commands.find((c) => c.id === cmdId)!.name;
      const d = args.length ? decodeMember(findCap(cap)!.id, 'args', cmdId, args) : { ok: true as const, value: {} };
      sent.push({ to: ALIAS[id], command: `${name}.${command}`, args: d.ok ? d.value : {} });
      const status = (await answer.get(`${name}.${command}`)?.()) ?? STATUS.OK;
      return { status, fields: new Uint8Array(0), rtt_ms: 1, link: 'tcp', t_hub_us: nowUs(), sent_us: nowUs(), rx_us: nowUs() };
    },
  });
  const make = () => createFlows(() => hub, { clock, log: () => undefined });
  hub.flows = make();
  await hub.flows.start();

  const event = (id: string, type: string, more: Record<string, unknown>) => void events.publish({ type, device: id, alias: ALIAS[id], t_hub_us: nowUs(), ...more });
  const rig: FlowRig = {
    ...web,
    get flows() {
      return hub.flows!;
    },
    clock,
    records,
    sent,
    answer,
    op: async (name, input = {}) => (HANDLERS as Record<string, (i: unknown, h: HubContext) => unknown>)[name](findOp(name)!.input.parse(input), hub) as never,
    press: (gesture = 'click', fields = { count: 1 }, ageUs = 0) => event(PAD, `button.${gesture}`, { part: 'event', member: gesture, fields, t_hub_us: nowUs() - ageUs }),
    say: (id, inst, member, value) => {
      values.set(id, { ...values.get(id), [`${inst}.${member}`]: value });
      event(id, `${inst}.${member}`, { part: 'state', member, fields: { [member]: value } });
    },
    comes: (id) => {
      presence.set(id, 'online');
      event(id, 'device.online', {});
    },
    goes: (id) => {
      presence.set(id, 'offline');
      event(id, 'device.offline', {});
    },
    entries: () => records.timeline(records.local(), { kinds: ['feed.*'], limit: 100 }).records,
    restart: async (whileOff) => {
      await hub.flows!.stop();
      await whileOff?.();
      hub.flows = make();
      await hub.flows.start();
    },
    close: async () => {
      await hub.flows!.stop();
      records.close();
      web.close();
    },
  };
  return rig;
}
