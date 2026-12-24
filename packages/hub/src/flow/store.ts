// What a flow, a trigger and a capture are kept as (design flow-f1 §4; tables flow_* and flows of hub.db): their specs
// with devices by id, what each has to remember through a restart, and the last runs of every flow.

import type { CaptureSpec, FlowSpec, RunView, TriggerSpec } from '@fractonica/protocol';

import type { Db } from '../db.ts';

/** Runs kept of one flow. */
export const RUNS_KEPT = 200;

export interface KeptCapture {
  /** The device's id. */
  device: string;
  name: string;
  spec: CaptureSpec;
  /** When it was first set, Unix s: its `keep` counts no entry of an earlier one of the same name. */
  made: number;
}
export interface KeptTrigger {
  name: string;
  on: boolean;
  spec: TriggerSpec;
}
export interface KeptFlow {
  name: string;
  on: boolean;
  spec: FlowSpec;
  /** When it was first set, Unix s (as a capture's). */
  made: number;
}

/** What a trigger remembers. */
export interface TriggerMemory {
  fired: number;
  /** When it last fired, Unix µs. */
  last: number | null;
  spent: boolean;
  /** A schedule's or a time's next firing, Unix µs: what tells after a restart that one was missed. */
  due?: number | null;
  /** A value's side of its limits: past them (true) or not. */
  past?: boolean;
  /** For `<device>.online` and `.offline`: whether the board was there when it was last known. */
  there?: boolean;
}
/** What a flow remembers besides its runs. */
export interface FlowMemory {
  skipped: number;
  /** Why it switched itself off. */
  off?: string;
}

export const NO_TRIGGER_MEMORY: TriggerMemory = { fired: 0, last: null, spent: false };

type Row = { json: string };
const iso = (): string => new Date().toISOString();

export class FlowStore {
  #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  // ---- captures ----

  captures(): KeptCapture[] {
    const rows = this.#db.prepare('SELECT device, name, json, made FROM flow_captures ORDER BY device, name').all() as (Row & { device: string; name: string; made: number })[];
    return rows.map((r) => ({ device: r.device, name: r.name, spec: JSON.parse(r.json) as CaptureSpec, made: r.made }));
  }
  capture(device: string, name: string): KeptCapture | null {
    const row = this.#db.prepare('SELECT json, made FROM flow_captures WHERE device = ? AND name = ?').get(device, name) as (Row & { made: number }) | undefined;
    return row ? { device, name, spec: JSON.parse(row.json) as CaptureSpec, made: row.made } : null;
  }
  setCapture(c: Omit<KeptCapture, 'made'>): KeptCapture {
    this.#db
      .prepare('INSERT INTO flow_captures (device, name, json, made, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (device, name) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
      .run(c.device, c.name, JSON.stringify(c.spec), Date.now() / 1000, iso());
    return this.capture(c.device, c.name)!;
  }
  removeCapture(device: string, name: string): boolean {
    return this.#db.prepare('DELETE FROM flow_captures WHERE device = ? AND name = ?').run(device, name).changes > 0;
  }

  // ---- triggers ----

  triggers(): KeptTrigger[] {
    const rows = this.#db.prepare('SELECT name, is_on, json FROM flow_triggers ORDER BY name').all() as (Row & { name: string; is_on: number })[];
    return rows.map((r) => ({ name: r.name, on: r.is_on === 1, spec: JSON.parse(r.json) as TriggerSpec }));
  }
  trigger(name: string): KeptTrigger | null {
    return this.triggers().find((t) => t.name === name) ?? null;
  }
  setTrigger(t: KeptTrigger): void {
    this.#db
      .prepare('INSERT INTO flow_triggers (name, is_on, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET is_on = excluded.is_on, json = excluded.json, updated_at = excluded.updated_at')
      .run(t.name, t.on ? 1 : 0, JSON.stringify(t.spec), iso());
  }
  removeTrigger(name: string): boolean {
    return this.#db.prepare('DELETE FROM flow_triggers WHERE name = ?').run(name).changes > 0;
  }

  // ---- flows ----

  flows(): KeptFlow[] {
    const rows = this.#db.prepare('SELECT name, is_on, json, made FROM flows ORDER BY name').all() as (Row & { name: string; is_on: number; made: number })[];
    return rows.map((r) => ({ name: r.name, on: r.is_on === 1, spec: JSON.parse(r.json) as FlowSpec, made: r.made }));
  }
  flow(name: string): KeptFlow | null {
    return this.flows().find((f) => f.name === name) ?? null;
  }
  setFlow(f: Omit<KeptFlow, 'made'>): KeptFlow {
    this.#db
      .prepare('INSERT INTO flows (name, is_on, json, made, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET is_on = excluded.is_on, json = excluded.json, updated_at = excluded.updated_at')
      .run(f.name, f.on ? 1 : 0, JSON.stringify(f.spec), Date.now() / 1000, iso());
    return this.flow(f.name)!;
  }
  /** The flow, what it and its blocks remember, and its runs. */
  removeFlow(name: string): boolean {
    return this.#db.transaction(() => {
      this.#db.prepare('DELETE FROM flow_runs WHERE flow = ?').run(name);
      this.forget(`flow/${name}`);
      this.forgetUnder(`block/${name}/`, []);
      return this.#db.prepare('DELETE FROM flows WHERE name = ?').run(name).changes > 0;
    })();
  }

  // ---- memory ----

  memory<T extends object>(key: string, none: T): T {
    const row = this.#db.prepare('SELECT json FROM flow_state WHERE key = ?').get(key) as Row | undefined;
    return row ? { ...none, ...(JSON.parse(row.json) as T) } : { ...none };
  }
  remember(key: string, value: object): void {
    this.#db.prepare('INSERT INTO flow_state (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json').run(key, JSON.stringify(value));
  }
  forget(key: string): void {
    this.#db.prepare('DELETE FROM flow_state WHERE key = ?').run(key);
  }
  /** Forgets every key that begins with `prefix` but those of `keep`. */
  forgetUnder(prefix: string, keep: readonly string[]): void {
    const rows = this.#db.prepare('SELECT key FROM flow_state WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix) as { key: string }[];
    for (const { key } of rows) {
      if (!keep.includes(key)) {
        this.forget(key);
      }
    }
  }

  // ---- runs ----

  /** A run as it stands; the oldest of its flow beyond RUNS_KEPT go when a new one is written. */
  setRun(r: RunView, startedUs: number): void {
    const { changes } = this.#db.prepare('UPDATE flow_runs SET state = ?, json = ? WHERE run = ?').run(r.state, JSON.stringify(r), r.run);
    if (changes) {
      return;
    }
    this.#db.prepare('INSERT INTO flow_runs (run, flow, started_us, state, json) VALUES (?, ?, ?, ?, ?)').run(r.run, r.flow, startedUs, r.state, JSON.stringify(r));
    this.#db
      .prepare('DELETE FROM flow_runs WHERE flow = ? AND started_us < (SELECT min(started_us) FROM (SELECT started_us FROM flow_runs WHERE flow = ? ORDER BY started_us DESC LIMIT ?))')
      .run(r.flow, r.flow, RUNS_KEPT);
  }
  runs(flow: string | undefined, limit: number): RunView[] {
    const rows = (flow === undefined
      ? this.#db.prepare('SELECT json FROM flow_runs ORDER BY started_us DESC, rowid DESC LIMIT ?').all(limit)
      : this.#db.prepare('SELECT json FROM flow_runs WHERE flow = ? ORDER BY started_us DESC, rowid DESC LIMIT ?').all(flow, limit)) as Row[];
    return rows.map((r) => JSON.parse(r.json) as RunView);
  }
  run(id: string): RunView | null {
    const row = this.#db.prepare('SELECT json FROM flow_runs WHERE run = ?').get(id) as Row | undefined;
    return row ? (JSON.parse(row.json) as RunView) : null;
  }
  countRuns(flow: string): number {
    return (this.#db.prepare('SELECT count(*) n FROM flow_runs WHERE flow = ?').get(flow) as { n: number }).n;
  }
  /** Runs the last hub process left unfinished: it stopped in the middle of them. They are not repeated. */
  interrupt(): number {
    const rows = this.#db.prepare("SELECT json FROM flow_runs WHERE state = 'running'").all() as Row[];
    for (const row of rows) {
      const r = JSON.parse(row.json) as RunView;
      this.setRun({ ...r, state: 'interrupted', ended: iso(), error: 'the hub stopped while it ran' }, 0);
    }
    return rows.length;
  }
}
