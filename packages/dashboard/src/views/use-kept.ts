// A KeptStream (api/kept-stream.ts) for as long as its view is on a page: it asks for the stream when the view opens
// and lets it go when the view closes.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { KeptStream, type KeptStreamOptions } from '../api/kept-stream.ts';
import type { Kept } from '../state/kept.ts';
import { viewClosed, viewOpened } from '../state/quiet-toasts.ts';

export interface UseKeptOptions extends Pick<KeptStreamOptions, 'open' | 'hidden'> {
  deviceId: string;
  /** Ask for the stream at once (a window, the wall), or as soon as this turns true; false: only when somebody presses START (the instrument's page). */
  auto: boolean;
}

export function useKept(o: UseKeptOptions): { kept: Kept; start: () => void; stop: () => void } {
  const latest = useRef(o);
  latest.current = o;
  const [stream] = useState(
    () =>
      new KeptStream({
        open: (on) => latest.current.open(on),
        ...(o.hidden ? { hidden: () => latest.current.hidden!() } : {}),
      }),
  );
  const kept = useSyncExternalStore(
    stream.subscribe,
    () => stream.state,
    () => stream.state,
  );
  const { auto } = o;
  useEffect(() => {
    if (auto) {
      stream.start();
    }
  }, [stream, auto]);
  useEffect(() => {
    document.addEventListener('visibilitychange', stream.look);
    return () => {
      document.removeEventListener('visibilitychange', stream.look);
      stream.stop();
    };
  }, [stream]);
  // the view says how its stream goes, not a toast
  const open = kept.phase !== 'off';
  const { deviceId } = o;
  useEffect(() => {
    if (open) {
      viewOpened(deviceId);
      return () => viewClosed(deviceId);
    }
  }, [open, deviceId]);
  return { kept, start: stream.start, stop: stream.stop };
}

/** Whether nobody sees `el` now: asked of the page it is on, which is another one while the view is kept on top (views/open.ts). */
export function isHidden(el: Element | null): boolean {
  return (el?.ownerDocument ?? document).visibilityState === 'hidden';
}
