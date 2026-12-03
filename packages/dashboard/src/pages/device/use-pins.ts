// A device's pins (device_pins, design wiring-w2 D2), shared by the Wiring page, the Overview's rows and the
// instrument pages: one query in the cache, so moving between them asks nothing new. A hub older than WIRING-2 does
// not have the op: the pages then show no pins and the Wiring page says the hub needs a restart.

import { useMemo } from 'react';

import type { DeviceDetail } from '../../api/types.ts';
import { useOp } from '../../hooks.ts';
import { pinsByInstance, type PinView } from '../../state/pins.ts';

export function useDevicePins(detail: DeviceDetail | undefined) {
  const q = useOp('device_pins', { device: `id:${detail?.device_id ?? ''}` }, { enabled: !!detail });
  const byInstance = useMemo(() => pinsByInstance(q.data), [q.data]);
  return { query: q, view: q.data, byInstance: byInstance as Map<string, readonly PinView[]> };
}
