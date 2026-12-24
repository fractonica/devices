// Human rendering of `fr sensor` (design phone-p1 D2, device-app D9): a line a channel with its unit, and a recording's
// summary with each channel's range. What a place was is in the file alone.

import { describe, expect, it } from 'vitest';

import type { Job } from '@fractonica/protocol';

import { renderResult } from '../src/render.ts';
import { formatReading } from '../src/render-sensor.ts';

const ok = (data: unknown) => ({ ok: true as const, cursor: '', data });
const who = { device: '02cafe000004', alias: 'iphone' };
const ax = { name: 'ax', quantity: 'acceleration', unit: 'm/s²' };
const roll = { name: 'roll', quantity: 'angle', unit: '°' };

describe('fr sensor output', () => {
  it('a number with its unit as it is written, a plain minus sign, and - for none', () => {
    expect([formatReading(ax, -9.8123), formatReading(roll, 312.44), formatReading(ax, null), formatReading({ quantity: 'temperature', unit: '°C' }, 21.5), formatReading({ quantity: 'near', unit: '' }, 1)]).toEqual([
      '-9.81 m/s²',
      '312.4°',
      '-',
      '21.5 °C',
      'yes',
    ]);
  });

  it('read: the names in a column, and how old the sample is when it is not of now', () => {
    const r = { ...who, instance: 'motion', age_ms: 20, channels: [{ ...ax, value: 0.1 }, { ...roll, value: -3 }] };
    expect(renderResult('sensor_read', ok(r)).out).toBe('iphone motion\n  ax    0.10 m/s²\n  roll  -3.0°');
    expect(renderResult('sensor_read', ok({ ...r, age_ms: 2340 })).out.split('\n')[0]).toBe('iphone motion, 2.3 s ago');
  });

  it('record: the job, its summary, each range; a channel without one is not told', () => {
    const result = {
      ...who,
      instance: 'motion',
      reason: 'done',
      samples: 500,
      dropped: 2,
      seconds: 10,
      rate_hz: 49.96,
      path: '/x/motion.csv',
      channels: [{ ...ax, min: -1, max: 1, mean: 0 }, { name: 'lat', quantity: 'position', unit: '°', min: null, max: null, mean: null }],
    };
    const job = { job_id: 'j_1', kind: 'sensor', status: 'completed', devices: [who.device], created_at: 't', updated_at: 't', result } as unknown as Job;
    const out = renderResult('sensor_record', ok(job)).out;
    expect(out).toContain('iphone motion: 500 samples in 10 s, 50.0 a second, 2 lost, done; file /x/motion.csv');
    expect(out).toContain('  ax   -1.00 m/s² to 1.00 m/s², mean 0.00 m/s²');
    expect(out).not.toContain('  lat');
  });
});
