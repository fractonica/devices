// DEVICE-APPS-1 and 2 (designs device-apps-d1, d2; spec 13 §13.15): the kinds of the apps of a device's screen, and the eight ops
// at the end of the registry. What they do is the hub's (packages/hub/test/device-apps.test.ts), what the apps do the
// page's (packages/device-page/test/).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { checkSetting, DEVICE_APP_KINDS, DEVICE_APP_OPS, OPS, type OpDef, REGISTRY_HASH, REGISTRY_INPUTS_HASH } from '../src/index.ts';

describe('the kinds', () => {
  it('have a name that goes into an address, once, and settings of different names', () => {
    expect(DEVICE_APP_KINDS.map((a) => a.kind)).toEqual(['slide-show', 'reader', 'clock', 'mixer']);
    for (const a of DEVICE_APP_KINDS) {
      expect(a.kind).toMatch(/^[a-z][a-z0-9-]{1,31}$/);
      const names = a.settings.map((s) => s.name as string);
      expect(new Set(names).size).toBe(names.length);
      expect(names).not.toContain('title'); // that is the app's name
    }
  });

  it('a setting is read as people write it', () => {
    const read = (kind: string, name: string, text: string) => checkSetting(DEVICE_APP_KINDS.find((k) => k.kind === kind)!.settings.find((s) => s.name === name)!, text);
    expect(read('reader', 'color', 'FC0')).toEqual({ value: '#ffcc00' });
    expect(read('reader', 'color', 'red')).toHaveProperty('problem');
    expect(read('reader', 'change', '5 Flavons')).toEqual({ value: '5λ' });
    expect(read('reader', 'change', '0λ')).toHaveProperty('problem');
    expect(read('clock', 'fade', '0ν')).toEqual({ value: '0ν' });
    expect(read('clock', 'faces', 'sky, ring sky')).toEqual({ value: 'sky,ring' });
    expect(read('clock', 'faces', ',')).toHaveProperty('problem');
    expect(read('slide-show', 'period', 'Each Helion, peaks and valley')).toHaveProperty('problem');
    expect(read('slide-show', 'period', 'Helion valley start node peak in Nuclide')).toEqual({ value: 'helion ascent peak descent valley' });
    expect(read('clock', 'wake', 'helion at 35 40 35 valley for 5 Flavons;nuclide peak')).toEqual({ value: 'helion valley at 35 40 for 5λ; nuclide peak' });
    expect(read('clock', 'wake', '')).toEqual({ value: '' });
    for (const bad of ['', 'moon', 'preon peak', 'helion peak at 78', 'helion peak at', 'helion at 3 every 2', 'helion every 3 from 4', 'helion in helion', 'nuclide in nuclide', 'flavon in nuclide', 'helion peak for 5λ']) {
      expect(read('slide-show', 'period', bad), bad).toHaveProperty('problem');
    }
    for (const bad of ['helion peak for', 'helion peak for 0λ', 'helion peak for ever']) {
      expect(read('mixer', 'wake', bad), bad).toHaveProperty('problem');
    }
    expect(read('reader', 'length', '39')).toHaveProperty('problem');
  });
});

describe('the ops of apps on devices', () => {
  const ops = DEVICE_APP_OPS as readonly OpDef[];
  it('are the last eight; the three things an app does are open to clients of the LAN, what names a folder is not', () => {
    expect(OPS).toHaveLength(191);
    expect(OPS.slice(-8)).toEqual([...DEVICE_APP_OPS]);
    expect(ops.map((o) => `${o.kind} ${o.tier} ${o.target} ${o.lan ?? '-'} fr ${o.cli!.path.join(' ')}`)).toEqual([
      'query read hub - fr device-app ls',
      'command mutate device devices fr device-app launch',
      'command mutate device devices fr device-app close',
      'command mutate device devices fr device-app shutdown',
      'command mutate hub - fr device-app make',
      'command mutate hub - fr device-app rm',
      'command mutate hub - fr device-app set',
      'query read hub - fr device-app folders',
    ]);
    for (const o of ops) {
      expect(o.summary.length, o.name).toBeLessThan(1000);
      expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
      expect(() => z.toJSONSchema(o.output!, { io: 'output' })).not.toThrow();
    }
    expect([REGISTRY_INPUTS_HASH, REGISTRY_HASH]).toEqual(['21b9c4cfa0f4', 'ae95feeb3e5e']);
  });
});
