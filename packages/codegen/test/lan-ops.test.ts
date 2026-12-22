// The page of what a client may ask of the fleet (design unify-u1-stage3 D3): docs/spec/13a-lan-ops.md is what `fr gen`
// writes from the op registry and packages/protocol/src/lan.ts, and it names every op and every command once.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { emitLanOps, GENERATED_FILES, LAN_OPS_FILE, loadModel } from '@fractonica/codegen';
import { type OpDef, OPS } from '@fractonica/protocol';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('the LAN page', () => {
  const model = loadModel(ROOT);
  const [file] = emitLanOps(model);

  it('is the committed file, one of those fr gen writes among hand-written ones', () => {
    expect(file!.path).toBe(LAN_OPS_FILE);
    expect(GENERATED_FILES).toContain(LAN_OPS_FILE);
    expect(readFileSync(join(ROOT, LAN_OPS_FILE), 'utf8')).toBe(file!.content);
  });

  it('has each op under its rights and each command of the catalog in its row', () => {
    const [open, admin, closed, commands] = ['## Ops a client', '## Ops that need', '## Closed on the LAN', '## Commands'].map((h, i, all) => {
      const from = file!.content.indexOf(h);
      expect(from).toBeGreaterThan(0);
      return file!.content.slice(from, all[i + 1] ? file!.content.indexOf(all[i + 1]!) : undefined);
    });
    for (const o of OPS as unknown as readonly OpDef[]) {
      const where = { devices: open, admin, nobody: closed }[o.lan ?? 'nobody']!;
      expect(where, o.name).toContain(`\`${o.name}\``);
      expect([open, admin, closed].filter((s) => s!.includes(`\`${o.name}\``)).length, o.name).toBe(1);
    }
    for (const c of model.capabilities) {
      const row = commands!.split('\n').find((l) => l.startsWith(`| \`${c.name}\` |`));
      expect(row, c.name).toBeDefined();
      for (const x of c.commands) {
        expect(row!.split(`\`${x.name}\``).length - 1, `${c.name}.${x.name}`).toBe(1);
      }
    }
  });
});
