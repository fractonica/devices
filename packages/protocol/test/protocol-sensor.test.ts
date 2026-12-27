// PHONE-1 stage B, its sensors (design phone-p1 D2, device-app D3-D9): the capability's quantities and their units in
// one table, and the two ops at the end of the registry. What they do is the hub's (packages/hub/test/sensor.test.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CATALOG } from '../src/gen/index.ts';
import { SensorQuantity, SensorStreamEndReason } from '../src/gen/caps/sensor.ts';
import {
  channelWords,
  findOp,
  JOB_KINDS,
  lanCommands,
  NO_VALUE,
  OPS,
  type OpDef,
  QUANTITIES,
  SENSOR_END_REASONS,
  SENSOR_OPS,
  sensorChannels,
  sensorValue,
} from '../src/index.ts';

const cap = CATALOG.capabilities.find((c) => c.name === 'fr.sensor')!;

describe('fr.sensor and its quantities', () => {
  it('every quantity of the capability has a unit people read, and none is left over', () => {
    expect(cap).toMatchObject({ id: 0x0016, version: '1.0' });
    expect(Object.keys(QUANTITIES)).toEqual(Object.keys(SensorQuantity));
    for (const [name, q] of Object.entries(QUANTITIES)) {
      expect(q.per, name).toBe(10 ** q.places); // nothing the wire says is rounded away
      expect(q.reads, name).toBeLessThanOrEqual(q.places);
    }
  });

  it('a wire value in its unit; the least i32 is none', () => {
    expect(NO_VALUE).toBe(-(2 ** 31));
    expect(sensorValue(-9812, 'acceleration')).toBe(-9.812);
    expect(sensorValue(101_325_000, 'pressure')).toBe(1013.25);
    expect(sensorValue(300_000_001, 'position')).toBe(30.0000001);
    expect(sensorValue(1, 'near')).toBe(1);
    expect(sensorValue(NO_VALUE, 'length')).toBeNull();
    expect(sensorValue(undefined, 'length')).toBeNull();
  });

  it('channels from `names` and `quantities`; one from a newer device is a number', () => {
    expect(sensorChannels('pressure height', ['pressure', 'length'])).toEqual([
      { name: 'pressure', quantity: 'pressure', index: 0 },
      { name: 'height', quantity: 'length', index: 1 },
    ]);
    expect(sensorChannels('ph', [77])).toEqual([{ name: 'ph', quantity: 'number', index: 0 }]);
    for (const [names, quantities] of [[undefined, undefined], ['', []], ['a b', ['number']], ['a', undefined]]) {
      expect(sensorChannels(names, quantities)).toBeNull();
    }
    expect([channelWords('air', 'pressure'), channelWords('near', 'near')]).toEqual(['air pressure', 'near']);
  });
});

describe('the sensor ops', () => {
  it('came at the end, about one device, and closed to clients of the LAN, as every command of a sensor is', () => {
    const ops = OPS.filter((o) => !/^widget_|^device_app_|^folder_list$/.test(o.name)); // they came after them (protocol-widget.test.ts, protocol-device-app.test.ts)
    expect(ops).toHaveLength(177);
    expect(ops.slice(-2)).toEqual([...SENSOR_OPS]);
    expect(SENSOR_OPS.map((o) => `${o.kind} ${o.tier} ${o.target} fr ${o.cli.path.join(' ')}`)).toEqual(['query read device fr sensor read', 'job mutate device fr sensor record']);
    for (const o of SENSOR_OPS as readonly OpDef[]) {
      expect(o.lan, o.name).toBeUndefined();
      expect(o.summary.length, o.name).toBeLessThan(1000);
      expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
    }
    expect(Object.keys(lanCommands(true))).not.toContain('fr.sensor');
    expect(findOp('sensor_record')!.input.parse({ device: 'x' })).toEqual({ device: 'x', seconds: 10 });
    expect(findOp('sensor_record')!.input.safeParse({ device: 'x', seconds: 3601 }).success).toBe(false);
    expect(findOp('sensor_record')!.input.safeParse({ device: 'x', rate_hz: 0 }).success).toBe(false);
    expect([...SENSOR_END_REASONS]).toEqual([...Object.keys(SensorStreamEndReason), 'timeout']);
    expect(JOB_KINDS).toContain('sensor');
    // With them REGISTRY_HASH was e73840c57c58 (inputs 77525b3d97f2).
  });
});

describe('a phone\'s flashlight and vibration (design phone-p1 stage B)', () => {
  it('are fr.led 1.1 and fr.haptic 1.2: `access` stands only where the trait `lent` does', () => {
    for (const [name, version, id] of [['fr.led', '1.1', 4], ['fr.haptic', '1.2', 3]] as const) {
      const cap = CATALOG.capabilities.find((c) => c.name === name)!;
      expect(cap.version, name).toBe(version);
      expect(cap.traits.find((t) => t.name === 'lent'), name).toMatchObject({ type: 'bool' });
      expect(cap.properties.find((p) => p.name === 'access'), name).toMatchObject({ id, type: 'Access', requires: { trait: 'lent' } });
      expect(cap.types.Access, name).toEqual(CATALOG.capabilities.find((c) => c.name === 'fr.camera')!.types.Access);
    }
  });
});
