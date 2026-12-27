// A phone's app that was closed and opened again shows its own clock, and has no page that could ask what should be there
// (a browser's page does: packages/device-page/src/apps/runtime.ts). So the hub launches what is in front on it once more,
// as soon as it is back (design device-apps-d3 §4). One that was only out of reach still says it shows the page, and is
// left alone, as is whatever else lies on its screen.

import type { HubEvent } from '@fractonica/protocol';

import type { Device, HubContext } from '../context.ts';
import type { DeviceApps, Run } from './index.ts';

/** It says what it shows first; a slow one, or one that is still busy, is asked again. */
const TRIES_MS = [1500, 5000, 15_000];

export interface ResumeOptions {
  apps: DeviceApps;
  events: Pick<HubContext['events'], 'subscribe'>;
  /** The device, if it is there. */
  device(id: string): Device | null;
  /** What a run's screen says it shows. */
  showing(r: Run): unknown;
}

export function createResume({ apps, events, device, showing }: ResumeOptions): { stop(): void } {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const cancel = (id: string) => {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
  };

  function later(id: string, n: number): void {
    cancel(id);
    if (n < TRIES_MS.length) {
      const t = setTimeout(() => void look(id, n, t), TRIES_MS[n]);
      t.unref();
      waiting.set(id, t);
    }
  }
  async function look(id: string, n: number, mine: ReturnType<typeof setTimeout>): Promise<void> {
    const its = apps.runs().filter((r) => r.device === id);
    const gone = its.filter((r) => r.state === 'front' && [undefined, 'clock'].includes(showing(r) as string | undefined));
    const dev = device(id);
    if (!dev || !gone.length || its.some((r) => r.state === 'coming')) {
      cancel(id); // away again, all there, or somebody launches one just now
      return;
    }
    for (const r of gone) {
      await apps.launch(dev, r.instance, r.app, r.woken).catch(() => undefined);
    }
    if (waiting.get(id) === mine) {
      later(id, n + 1);
    }
  }

  const off = events.subscribe((e: HubEvent) => {
    if (e.type === 'device.online' && e.device && apps.runs().some((r) => r.device === e.device && r.state === 'front')) {
      later(e.device, 0);
    } else if (e.type === 'device.offline' && e.device) {
      cancel(e.device);
    }
  });
  return {
    stop(): void {
      off();
      [...waiting.keys()].forEach(cancel);
    },
  };
}
