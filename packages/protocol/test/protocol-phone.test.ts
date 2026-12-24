// PHONE-1, stage A (design phone-p1 D1, D11): the sizes and reasons a phone's cameras and microphone add to the ops,
// and view_open. The registry before them is UNIFY-1's (protocol-records.test.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AUDIO_IN_CAP, AudioInAccess, AudioInStreamEndReason, CameraAccess, CameraFrameSize, CameraLess } from '../src/gen/index.ts';
import {
  AUDIO_IN_END_REASONS,
  CAMERA_FRAME_SIZES,
  findOp,
  HUB_EVENT_FIELDS,
  OPS,
  registryHashOf,
  registryInputsHashOf,
  STREAM_KINDS,
  ViewOpenSchema,
  viewPath,
  VIEWS_MAX,
} from '../src/index.ts';

import { beforeFeed } from './before-feed.ts';

describe('PHONE-1 ops (design phone-p1)', () => {
  it('view_open came after the record ops, on `fr view <device>`: this hub\'s, never the LAN\'s, and moves REGISTRY_HASH', () => {
    const o = findOp('view_open')!;
    // FEED-1 adds three after it (protocol-feed.test.ts).
    const ops = beforeFeed(OPS);
    expect(ops).toHaveLength(154);
    expect(ops.at(-1)!.name).toBe('view_open');
    expect(o).toMatchObject({ kind: 'command', tier: 'mutate', target: 'hub', cli: { path: ['view'], positional: ['device'] }, mcp: { idempotent: true } });
    expect(o.lan).toBeUndefined();
    expect(o.summary.length).toBeLessThan(1000);
    expect(registryInputsHashOf(ops)).toBe('f6da4908f54f');
    expect(registryHashOf(ops)).toBe('cc953a160833');
  });

  it('view_open takes a device and its instances (default its cameras); its answer and its event name the views', () => {
    const input = findOp('view_open')!.input;
    expect(input.parse({ device: 'iphone' })).toEqual({ device: 'iphone', wall: true });
    expect(input.safeParse({ device: 'iphone', instances: ['back', 'mic'], wall: false }).success).toBe(true);
    for (const bad of [{}, { device: '' }, { device: 'iphone', instances: [] }, { device: 'iphone', instances: [''] }, { device: 'iphone', instances: Array(VIEWS_MAX + 1).fill('back') }]) {
      expect(input.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const view = { device: '0a1b2c3d4e5f', alias: 'iphone', instance: 'back', cap: 'fr.camera' };
    expect(ViewOpenSchema.safeParse({ views: [{ ...view, url: 'http://127.0.0.1:7420/#/view/iphone/back' }], walls: 1 }).success).toBe(true);
    expect(HUB_EVENT_FIELDS['view.open'].safeParse({ views: [view] }).success).toBe(true);
    expect(HUB_EVENT_FIELDS['view.open'].safeParse({ views: [{ alias: 'iphone' }] }).success).toBe(false);
    expect(viewPath('iphone', 'back')).toBe('/#/view/iphone/back');
    expect(viewPath('my phone', 'a/b')).toBe('/#/view/my%20phone/a%2Fb');
    expect(() => z.toJSONSchema(ViewOpenSchema, { io: 'output' })).not.toThrow();
  });

  it('the ops spell the capability\'s sizes and reasons; live sound keeps the audio.stream_* events', () => {
    expect(Object.keys(CameraFrameSize)).toEqual([...CAMERA_FRAME_SIZES]);
    expect(Object.keys(AudioInStreamEndReason)).toEqual(AUDIO_IN_END_REASONS.filter((r) => r !== 'timeout'));
    for (const name of ['camera_snap', 'camera_stream', 'camera_set']) {
      expect(findOp(name)!.input.safeParse({ device: 'iphone', seconds: 5, frame_size: 'hd' }).success, name).toBe(true);
      expect(findOp(name)!.input.safeParse({ device: 'iphone', seconds: 5, frame_size: 'fhd' }).success, name).toBe(true);
    }
    expect(CameraAccess).toEqual({ open: 0, off: 1, taken: 2 });
    expect(AudioInAccess).toEqual(CameraAccess);
    expect(CameraLess).toEqual({ none: 0, network: 1, heat: 2 });
    expect(AUDIO_IN_CAP.properties.map((p) => [p.id, p.name])).toContainEqual([4, 'access']);
    expect(STREAM_KINDS).toEqual(['csi', 'jpeg', 'samples']);
  });
});
