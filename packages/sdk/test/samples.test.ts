// smp1 (design phone-p1 D2): the blocks of an fr.sensor stream, there and back, and bytes that are none.
import { describe, expect, it } from 'vitest';

import { encodeSampleBlock, parseSampleBlock, SampleParseError, sampleValue } from '../src/samples.ts';
import { wireStart } from '../src/streams.ts';
import { SAMPLE_NO_VALUE } from '../src/wire.ts';

describe('smp1 blocks', () => {
  const samples = [
    { tUs: 0xffffff00, values: [-9812, 12, SAMPLE_NO_VALUE] },
    { tUs: 0x00000010, values: [-9800, -7, 5] },
  ];
  it('reads what was written: the bytes of the layout, little-endian', () => {
    const b = encodeSampleBlock({ seq: 3, firstIndex: 40 }, samples);
    expect(b).toHaveLength(12 + 2 * 16);
    expect([...b.subarray(0, 20)]).toEqual([3, 0, 0, 0, 40, 0, 0, 0, 3, 0, 0, 0, 0x00, 0xff, 0xff, 0xff, 0xac, 0xd9, 0xff, 0xff]);
    // As a socket hands it over: in the middle of a larger, unaligned buffer.
    const inside = new Uint8Array(b.length + 3);
    inside.set(b, 3);
    const p = parseSampleBlock(inside.subarray(3));
    expect(p).toMatchObject({ seq: 3, firstIndex: 40, channels: 3, bytes: 44 });
    expect([...p.tUs]).toEqual([0xffffff00, 0x10]);
    expect([...p.raw]).toEqual(samples.flatMap((s) => s.values));
    expect([sampleValue(p, 0, 0, 1000), sampleValue(p, 0, 2, 1000), sampleValue(p, 1, 2, 1000), sampleValue(p, 9, 0, 1)]).toEqual([-9.812, null, 0.005, null]);
  });
  it('refuses what is no block', () => {
    const b = encodeSampleBlock({ seq: 0, firstIndex: 0 }, samples);
    const none = (bytes: Uint8Array) => expect(() => parseSampleBlock(bytes)).toThrow(SampleParseError);
    none(b.subarray(0, 11));
    none(b.subarray(0, 12)); // a head alone
    none(b.subarray(0, 30)); // half a sample
    none(Uint8Array.from(b, (v, i) => (i === 8 ? 0 : v)));
    none(Uint8Array.from(b, (v, i) => (i === 8 ? 17 : v)));
    expect(() => encodeSampleBlock({ seq: 0, firstIndex: 0 }, [])).toThrow(SampleParseError);
    expect(() => encodeSampleBlock({ seq: 0, firstIndex: 0 }, [{ tUs: 0, values: [1] }, { tUs: 1, values: [1, 2] }])).toThrow(SampleParseError);
  });
  it('asks for a rate in either spelling', () => {
    expect([wireStart({ rateHz: 100 }), wireStart({ rate_hz: 20 })]).toEqual([{ rate_hz: 100 }, { rate_hz: 20 }]);
  });
});
