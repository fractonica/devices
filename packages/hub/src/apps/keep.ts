// What an /app/stream socket with `keep` does when it has no stream (design phone-p1 D7, D12): wait, and for what, or
// ask again, and when. Only the decision; apps/stream.ts carries it out.

import type { StreamEndedFrame, StreamWaitReason } from '@fractonica/sdk/wire';

/** The property `access` of fr.camera 1.1 and fr.audio_in 1.2: whether the instrument may be started now. */
export type Access = 'open' | 'off' | 'taken';
const ACCESS: readonly Access[] = ['open', 'off', 'taken'];

/** `access` as the mirror holds it (its name, or its number); a board that never said one is open. */
export function accessOf(v: unknown): Access {
  return ACCESS.includes(v as Access) ? (v as Access) : typeof v === 'number' ? (ACCESS[v] ?? 'open') : 'open';
}

export interface Wait {
  reason: StreamWaitReason;
  message?: string;
  /** Asked again after this; null: only when something changes (the device is back, `access`, a stream somebody begins). */
  inMs: number | null;
}

/** Asked again after a stream that broke off, and after a device that was busy: the n-th time without a block in between. */
export const AGAIN_MS: readonly number[] = [300, 1000, 2000, 4000, 5000];
export const BUSY_MS: readonly number[] = [1000, 2000, 3000];
const nth = (list: readonly number[], n: number) => list[Math.min(n, list.length - 1)];

/** A start with these is refused the same way however often it is asked. */
const FINAL = new Set(['INVALID_ARGS', 'NOT_FOUND', 'CAPABILITY_UNSUPPORTED', 'AMBIGUOUS_SELECTOR']);

/** What follows a stream's end, or a start that was refused (`code`), with `access` as it is now, after `tries` in a row that gave nothing. */
export function afterEnd(end: { reason?: StreamEndedFrame['reason']; code?: string; message?: string }, access: Access, tries: number): Wait {
  if (access !== 'open') {
    return { reason: access === 'off' ? 'off' : 'busy', inMs: null };
  }
  const message = end.message !== undefined ? { message: end.message } : {};
  if (end.code !== undefined && FINAL.has(end.code)) {
    return { reason: 'refused', ...message, inMs: null };
  }
  if (end.reason === 'stopped') {
    return { reason: 'stopped', inMs: null };
  }
  if (end.reason === 'interrupted' || end.code === 'DEVICE_BUSY') {
    return { reason: 'busy', ...message, inMs: nth(BUSY_MS, tries) };
  }
  return { reason: 'again', ...message, inMs: nth(AGAIN_MS, tries) };
}
