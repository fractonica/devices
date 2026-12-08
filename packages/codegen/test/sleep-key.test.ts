// A profile's `sleep` section (design sleep-key-s1): the SleepKey the glue makes, and what is refused.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';

import { generateFirmware, loadModel, SchemaError } from '../src/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MODEL = loadModel(ROOT);
const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function glue(profile: string, edit: (y: any) => void = () => {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'fr-sleep-key-'));
  temps.push(dir);
  for (const d of ['hardware', 'firmware/partitions', 'firmware/profiles', 'firmware/apps/node/CMakeLists.txt']) {
    cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  }
  const file = join(dir, 'firmware', 'profiles', `${profile}.profile.yaml`);
  const y = parse(readFileSync(file, 'utf8'));
  edit(y);
  writeFileSync(file, stringify(y));
  const r = generateFirmware({ sourceDir: dir, profile, outDir: join(dir, 'out'), write: false, model: MODEL });
  return r.files.find((f) => f.path === 'fr_board/fr_board.cpp')!.content;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function problems(profile: string, edit: (y: any) => void): string {
  try {
    glue(profile, edit);
  } catch (e) {
    if (e instanceof SchemaError) {
      return e.issues.map((i) => i.message).join('; ');
    }
    throw e;
  }
  throw new Error('expected a SchemaError');
}

describe('sleep (design sleep-key-s1)', () => {
  it("c3t-tap's button on GPIO7, its buzzer's and strip's pins held, after the services' init", () => {
    const cpp = glue('c3t-tap');
    expect(cpp).toContain('fr::SleepKey sleep_key{inst_button::service, {.hold_ms = 5000, .wake_gpio = 7, .hold = 0x440ull}};');
    expect(cpp).toContain('#include "fr/services/sleep_key.hpp"');
    const at = (s: string) => cpp.indexOf(s);
    expect(at('inst_strip::service.init(core)')).toBeGreaterThan(0);
    expect(at('sleep_key.bind_buzzer(inst_buzzer::service);')).toBeGreaterThan(at('inst_strip::service.init(core)'));
    expect(at('sleep_key.bind_light(inst_strip::service);')).toBeGreaterThan(0);
    expect(at('sleep_key.init(core, fr::core::standby())')).toBeGreaterThan(at('sleep_key.bind_light'));
  });

  it('a profile without it has nothing of it; the buzzer and the light are optional', () => {
    expect(glue('c3t-tap', (y) => delete y.sleep)).not.toContain('sleep_key');
    const bare = glue('c3t-tap', (y) => (y.sleep = { button: 'button', hold_ms: 2000 }));
    expect(bare).toContain('{.hold_ms = 2000, .wake_gpio = 7, .hold = 0x0ull}');
    expect(bare).not.toContain('bind_buzzer');
  });

  it('refuses an instance that is missing or of another kind, a pin that is not low when pressed, a key in use', () => {
    expect(problems('c3t-tap', (y) => (y.sleep.button = 'nobody'))).toContain("no instance 'nobody'");
    expect(problems('c3t-tap', (y) => (y.sleep.button = 'buzzer'))).toContain("'buzzer' is fr.buzzer, not fr.button");
    expect(problems('c3t-tap', (y) => (y.sleep.light = 'buzzer'))).toContain("'buzzer' is fr.buzzer, not fr.pixels");
    expect(problems('c3t-tap', (y) => (y.caps.button.config = { active_level: 'high' }))).toContain('cannot wake the chip');
    expect(problems('c6e-paper', (y) => (y.sleep = { button: 'key' }))).toContain("already face's key");
    expect(problems('c3t-tap', (y) => (y.sleep.hold_ms = 10))).not.toBe('');
  });
});
