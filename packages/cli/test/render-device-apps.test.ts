// `fr device-app …` in words (design device-apps-d1).
import { describe, expect, it } from 'vitest';

import { deviceAppRenderer, ranges } from '../src/render-device-apps.ts';

const say = (op: string, data: unknown) => (deviceAppRenderer(op) as (d: unknown) => string)(data);
const APP = { app: 'slide-show', kind: 'slide-show', title: 'Slide Show', about: 'Photos.', background: true, settings: { folder: '/p', fade: '2ν' }, own: ['folder'], content: { found: 305, of: 308, missing: [4, 5, 9], ignored: 1 } };
const RUN = { device: 'd', alias: 'kitchen', instance: 'screen', app: 'slide-show', state: 'background', have: 12, of: 305, there: false };

describe('apps on devices', () => {
  it('says what is set, what is missing, and where it runs', () => {
    expect(ranges([1, 2, 3, 7, 9, 10])).toBe('1-3, 7, 9-10');
    const text = say('device_app_list', { apps: [APP], screens: [{ alias: 'kitchen', instance: 'screen', online: true }, { alias: 'hall', instance: 'screen', online: false }], running: [RUN] });
    expect(text).toContain('photos: 305 of 308\n  missing: 4-5, 9\n  ignored: 1');
    expect(text).toContain('folder: /p\n  fade: 2ν (from the start)');
    const quotes = { app: 'q', kind: 'reader', title: 'Q', about: 'Texts.', background: true, settings: { source: '' }, own: [], content: { found: 2, ignored: 0, sample: [{ text: 'a\nb', by: 'c' }], fields: ['x'] } };
    expect(say('device_app_make', quotes)).toBe('q  Q: Texts.\n  source: not set\n  texts: 2\n  fields there: x\n  > a / b (c)');
    expect(text).toContain('screens: kitchen, hall (away)');
    expect(text).toContain('kitchen  slide-show is in the background, 12 of 305 on the device (its page is not open now)');
    expect(say('device_app_shutdown', { ...RUN, state: 'off', have: undefined, of: undefined })).toBe('kitchen  slide-show is not running');
    expect(say('folder_list', { path: '/p', folders: ['a'], pictures: 3, texts: ['b.csv'] })).toBe('/p  3 pictures\n  a/\n  b.csv');
    expect(deviceAppRenderer('widget_list')).toBeUndefined();
  });
});
