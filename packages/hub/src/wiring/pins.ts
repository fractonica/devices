// device_pins (DEVICE_PINS_OPS in packages/protocol/src/ops/wiring.ts; design wiring-w2 D2): which GPIO each instance
// of a device uses, for the dashboard's Wiring page and its instruments, `fr devices pins` and agents. Spread into
// HANDLERS (packages/hub/src/ops.ts).
// - The firmware it runs is found as capability_list finds it (the router's fw_id prefix, else the registry's, else
//   the last one heard), and its artifact manifest gives the pins when the build recorded them (WIRING-2 builds on).
// - Else its profile in the hub's checkout, generated as `fr gen firmware` would without writing anything, with a
//   note saying so and the instances that differ from what it runs (drift). A bind changed alone cannot be seen.
// - The board's headers, name and free pins are read from the checkout's board file.
// - @fractonica/codegen is imported on first use, never at startup (hub-c2-build's rule, as wiring/catalog.ts).

import type { BoardManifest, FirmwareResult } from '@fractonica/codegen';
import type { DevicePins, DevicePinsOpName, ManifestCap, ManifestPin, PinInstance } from '@fractonica/protocol';

import { manifestByFwPrefix } from '../artifacts.ts';
import type { Handler, HubContext } from '../context.ts';
import { kvGet } from '../db.ts';
import { resolveOne } from '../registry/hub.ts';
import { routerInfo, routerInstances } from '../router/index.ts';

type Codegen = typeof import('@fractonica/codegen');
type Model = ReturnType<Codegen['loadModel']>;

let codegen: Promise<Codegen> | null = null;
const loadCodegen = (): Promise<Codegen> => (codegen ??= import('@fractonica/codegen'));

/** How long a generated profile and the loaded schema are reused: a page that asks again reads no YAML. */
const CACHE_MS = 15_000;
const models = new Map<string, { at: number; model: Model }>();
const profiles = new Map<string, { at: number; result: Generated }>();

type Generated = { manifest: FirmwareResult['manifest'] } | { error: string };

function errorText(cg: Codegen, e: unknown): string {
  if (e instanceof cg.SchemaError) {
    return e.issues.map((i) => cg.formatIssue(i)).join('; ');
  }
  return e instanceof Error ? e.message : String(e);
}

/** The profile as the checkout would build it now (nothing written), or why it does not generate. */
async function generated(sourceDir: string, profile: string): Promise<Generated> {
  const key = `${sourceDir}\u0000${profile}`;
  const now = Date.now();
  const hit = profiles.get(key);
  if (hit && now - hit.at < CACHE_MS) {
    return hit.result;
  }
  const cg = await loadCodegen();
  let result: Generated;
  try {
    let m = models.get(sourceDir);
    if (!m || now - m.at >= CACHE_MS) {
      m = { at: now, model: cg.loadModel(sourceDir) };
      models.set(sourceDir, m);
    }
    const r = cg.generateFirmware({ sourceDir, profile, outDir: sourceDir, write: false, model: m.model });
    result = { manifest: r.manifest };
  } catch (e) {
    result = { error: errorText(cg, e) };
  }
  profiles.set(key, { at: now, result });
  return result;
}

async function boardFile(sourceDir: string, id: string | null): Promise<BoardManifest | null> {
  if (!id) {
    return null;
  }
  const cg = await loadCodegen();
  try {
    return cg.loadBoardManifest(sourceDir, id);
  } catch {
    return null; // a board file the checkout lacks (a Linux node's) or that does not parse: no headers, no free pins
  }
}

function instanceOf(c: ManifestCap): PinInstance {
  return { name: c.name, port: c.port, cap: c.cap, driver: c.driver ?? null, bind: c.bind ?? null, pins: (c.pins ?? []) as ManifestPin[] };
}

/** Whether a build recorded its pins: every instance of a WIRING-2 build has `pins`, if only []. */
const hasPins = (caps: readonly ManifestCap[] | undefined): caps is ManifestCap[] => !!caps?.length && caps.every((c) => Array.isArray(c.pins));

/** The instances whose name, port, capability or driver differ between what the device runs and the profile now. */
function driftOf(running: readonly { name: string; port: number; cap: string; driver?: string | null }[] | null, profile: readonly ManifestCap[]): string[] {
  if (!running?.length) {
    return [];
  }
  const names = new Set([...running.map((r) => r.name), ...profile.map((p) => p.name)]);
  return [...names]
    .filter((name) => {
      const a = running.find((r) => r.name === name);
      const b = profile.find((p) => p.name === name);
      return !a || !b || a.port !== b.port || a.cap !== b.cap || (a.driver != null && a.driver !== b.driver);
    })
    .sort();
}

/** The pins a device's firmware uses (design wiring-w2 D2). */
export async function devicePins(hub: Pick<HubContext, 'db' | 'hubSourceDir'> & Partial<Pick<HubContext, 'registry' | 'router'>>, selector: string): Promise<DevicePins> {
  const dev = resolveOne(hub, selector);
  const fw = routerInfo(hub.router, dev.device_id)?.fw_id_prefix ?? dev.fw_id ?? kvGet(hub.db, `device_fw:${dev.device_id}`) ?? null;
  let art: ReturnType<typeof manifestByFwPrefix> = null;
  try {
    art = fw ? manifestByFwPrefix(hub.db, fw) : null;
  } catch {
    // an unreadable manifest: as if the hub had no build of it
  }

  let source: DevicePins['source'] = 'none';
  let note: string | null = null;
  let caps: ManifestCap[] = [];
  let testPin: number | null = null;
  let drift: string[] = [];
  const profile = art?.profile ?? dev.profile ?? null;
  let board = art?.board ?? dev.board ?? null;

  if (art && hasPins(art.caps)) {
    source = 'build';
    caps = art.caps;
    testPin = art.test_pin ?? null;
  } else if (profile) {
    const g = await generated(hub.hubSourceDir, profile);
    if ('manifest' in g) {
      source = 'profile';
      caps = g.manifest.caps as ManifestCap[];
      testPin = g.manifest.test_pin;
      board = g.manifest.board;
      note = art
        ? `The firmware it runs was built before builds recorded their pins: these are the pins of its profile ${profile} in the checkout now. Build and update it to read them from its own build.`
        : `This hub has no build of the firmware it runs: these are the pins of its profile ${profile} in the checkout now.`;
      drift = driftOf(art?.caps ?? routerInstances(hub.router, dev.device_id), caps);
    } else {
      note = /not found/.test(g.error)
        ? `This hub has no build of the firmware it runs and its checkout has no profile ${profile}, so it does not know its pins.`
        : `Its profile ${profile} does not generate in the checkout now: ${g.error}`;
    }
  } else {
    note = 'This hub has no build of the firmware it runs and no profile for it, so it does not know its pins.';
  }

  const instances = caps.map(instanceOf);
  const b = await boardFile(hub.hubSourceDir, board);
  const used = new Set(instances.flatMap((i) => i.pins.map((p) => p.gpio)));
  const boardPins: DevicePins['board_pins'] = [];
  if (source !== 'none') {
    if (testPin !== null && !used.has(testPin)) {
      boardPins.push({ gpio: testPin, role: 'test_pin' });
    }
    const battery = b?.battery?.gpio;
    if (battery !== undefined && !used.has(battery)) {
      boardPins.push({ gpio: battery, role: 'battery' });
    }
  }
  for (const p of boardPins) {
    used.add(p.gpio);
  }
  const { confidence, ...rows } = (b?.headers ?? {}) as { confidence?: string } & Record<string, (number | string)[]>;
  return {
    device_id: dev.device_id,
    alias: dev.alias,
    source,
    note,
    fw_id: fw,
    build_id: art?.build_id ?? null,
    profile,
    board,
    board_name: typeof b?.name === 'string' ? b.name : null,
    instances,
    board_pins: boardPins,
    headers: rows,
    headers_confidence: confidence ?? null,
    free: source === 'none' ? [] : [...new Set(b?.pins.free ?? [])].filter((p) => !used.has(p)).sort((x, y) => x - y),
    drift,
  };
}

export const DEVICE_PINS_HANDLERS: Record<DevicePinsOpName, Handler> = {
  device_pins: (input: { device: string }, hub) => devicePins(hub, input.device),
};
