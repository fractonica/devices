// Where an app runs, as its page says it (state/device-apps.ts).
import { describe, expect, it } from 'vitest';

import type { DeviceAppRun } from '@fractonica/protocol/client';

import { ordinal, placesOf, placeWord } from '../src/state/device-apps.ts';

const run = (alias: string, app: string, state: 'front' | 'background', parts: string[] = [], there = true) =>
  ({ device: `id-${alias}`, alias, instance: 'screen', app, state, there, ...(parts.length ? { parts: parts.map((p) => ({ app: p })) } : {}) }) as DeviceAppRun;
const titles = new Map([['mixer', 'Mixer']]);
const words = (app: string, runs: DeviceAppRun[]) => placesOf(app, runs).map((p) => `${p.run.alias}: ${placeWord(p, titles)}`);

describe('where an app runs', () => {
  it('counts the Mixer that shows it', () => {
    const runs = [run('hall', 'mixer', 'front', ['slide-show', 'clock']), run('desk', 'clock', 'front')];
    expect(words('clock', runs)).toEqual(['desk: on the screen', 'hall: in Mixer, on the screen']);
    expect(words('mixer', runs)).toEqual(['hall: on the screen']);
    expect(words('reader', runs)).toEqual([]);
  });
  it('names a screen once, by what is in front there', () => {
    expect(words('clock', [run('hall', 'mixer', 'front', ['clock']), run('hall', 'clock', 'background')])).toEqual(['hall: in Mixer, on the screen']);
    expect(words('clock', [run('hall', 'mixer', 'background', ['clock']), run('hall', 'clock', 'front')])).toEqual(['hall: on the screen']);
  });
  it('says that a device is away', () => {
    expect(words('clock', [run('hall', 'clock', 'front', [], false)])).toEqual(['hall: on the screen, once it is back']);
  });
});

it('ordinals', () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 35, 77, 111, 900].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '35th', '77th', '111th', '900th']);
});
