// When an app in the background comes to the front by itself, or how long one that did stays (design device-apps-d3).

import type { DeviceAppRun } from '@fractonica/protocol/client';

import { FTime } from '../../ui/index.ts';

export function RunTime({ run }: { run: DeviceAppRun }) {
  if (run.woken) {
    return run.until ? (
      <span data-woken="">
        woke, goes <FTime at={run.until * 1_000_000} form="relative" />
      </span>
    ) : (
      <span data-woken="">woke, stays until it is closed</span>
    );
  }
  return run.wakes ? (
    <span data-wakes={run.wakes}>
      wakes <FTime at={run.wakes * 1_000_000} form="relative" />
    </span>
  ) : null;
}
