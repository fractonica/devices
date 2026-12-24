// The Feed (designs feed-f1, flow-f1): feed_list and feed_sources in the registry, their inputs and answers, and what an
// entry says in words. The registry before them is PHONE-1's (protocol-phone.test.ts); the ops of captures, triggers and
// flows that came with them are in protocol-flow.test.ts.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CATALOG } from '../src/gen/index.ts';
import { FEED_MEDIA, FEED_OPS, FeedSourcesSchema, feedKind, feedMedium, feedType, feedWords, findOp, OPS, readingUnit, readingValue } from '../src/index.ts';

describe('the ops of the Feed', () => {
  it("are this hub's own and never the LAN's", () => {
    expect(OPS.filter((o) => o.name.startsWith('feed_')).map((o) => o.name)).toEqual(['feed_list', 'feed_sources']);
    for (const o of FEED_OPS) {
      expect(findOp(o.name)).toMatchObject({ target: 'hub', kind: 'query', tier: 'read' });
      expect(findOp(o.name)!.lan).toBeUndefined();
      expect(o.summary.length, o.name).toBeLessThan(1100);
      expect(() => z.toJSONSchema(o.output!, { io: 'output' })).not.toThrow();
    }
    expect(FEED_OPS.map((o) => `fr ${o.cli.path.join(' ')}`)).toEqual(['fr feed ls', 'fr feed sources']);
  });

  it('the filters: any of several of each; a type may be one the owner made up', () => {
    const input = findOp('feed_list')!.input;
    expect(input.parse({})).toEqual({ limit: 50 });
    expect(input.safeParse({ device: ['desk', 'tag:lab'], type: ['journal', 'photo', 'moon-photo'], cap: ['fr.battery', 'button'], kind: ['sensor.*'], since: 'now', until: 1791460800, q: 'moon' }).success).toBe(true);
    for (const bad of [{ type: ['Two words'] }, { type: [] }, { device: [] }, { cap: ['a,b'] }, { kind: ['Bad Kind'] }, { limit: 501 }]) {
      expect(input.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(FeedSourcesSchema.safeParse({ boards: [{ device: 'a0b1c2d3e4f5', alias: 'desk', board: null }], types: [{ type: 'photo', entries: 3 }], caps: ['fr.camera'] }).success).toBe(true);
  });
});

describe('an entry', () => {
  it('has a type of its owner\'s, and a medium every page can draw', () => {
    expect([feedKind('photo'), feedKind('journal')]).toEqual(['feed.photo', 'journal.*']);
    expect([feedType('feed.moon-photo'), feedType('journal.story'), feedType('sensor.reading')]).toEqual(['moon-photo', 'journal', null]);
    for (const medium of FEED_MEDIA) {
      expect(feedMedium({ medium })).toBe(medium);
    }
    expect([feedMedium({}), feedMedium({ medium: 'hologram' })]).toEqual(['note', 'note']);
  });

  it('says what it holds, and nothing of time or place', () => {
    const say = (medium: string, data: Record<string, unknown> = {}) => feedWords({ kind: 'feed.x', data: { medium, ...data } });
    expect(say('photo', { width: 1600, height: 1200 })).toBe('a photo, 1600×1200');
    expect(say('photo')).toBe('a photo');
    expect(say('timelapse', { frames: 12, width: 800, height: 600 })).toBe('a timelapse of 12 pictures, 800×600');
    expect(say('video', { width: 800, height: 600, duration: 4 })).toBe('a video, 800×600');
    expect(say('value', { measures: 'battery voltage', unit: 'mV', value: 3712 })).toBe('battery voltage: 3.71 V');
    expect(say('value', { instance: 'motor', member: 'position', value: 40 })).toBe('motor.position: 40');
    expect(say('curve', { measures: 'battery voltage', unit: 'mV', min: 3712, max: 3990 })).toBe('battery voltage: 3.71 to 3.99 V');
    expect(say('curve', { instance: 'csi', member: 'motion', min: 4, max: 4 })).toBe('csi.motion: 4');
    expect(say('note')).toBe('');
    expect(feedWords({ kind: 'journal.entry', data: { title: 'x' } })).toBe('');
  });

  it('writes a value in the unit people read', () => {
    expect(readingValue(3712, 'mV')).toBe('3.71 V');
    expect(readingValue(3712, 'mV', true)).toBe('3.71');
    expect(readingValue(100_400, 'mg')).toBe('100.4 g');
    expect(readingValue(215, 'degC/10')).toBe('21.5 °C');
    expect(readingValue(12, null)).toBe('12');
    expect(readingValue(12.345, '')).toBe('12.3');
    expect(readingValue(undefined, 'mV')).toBe('');
    expect([readingUnit('mV'), readingUnit('Hz'), readingUnit(null)]).toEqual(['V', 'Hz', '']);
    // The names of units come from the catalog: these three are still spelled so there.
    const units = new Set(CATALOG.capabilities.flatMap((c) => c.properties.map((p) => p.unit)));
    expect([...units]).toEqual(expect.arrayContaining(['mV', 'mg', 'degC/10']));
  });
});
