// One instrument's view, by its device and name (design phone-p1 D8): the capability's own view (a camera, a
// microphone, a sensor); else what its page draws for it (a motor's dial, a strip's colours), in a view's frame; else the plain one.
// The wall (pages/wall.tsx) and a window (pages/view.tsx) draw it.

import type { ComponentType, ReactNode } from 'react';

import type { CatalogCapability } from '@fractonica/protocol/gen';

import { OpError } from '../api/rest.ts';
import type { DeviceDetail } from '../api/types.ts';
import { useOp } from '../hooks.ts';
import { PANELS } from '../pages/device/panels.ts';
import { NOT_INSTRUMENTS, useInstrumentRows, usePanelProps } from '../pages/device/use-instruments.ts';
import type { InstanceView } from '../state/caps.ts';
import type { KeptWords } from '../state/kept.ts';
import { CameraView } from './camera.tsx';
import { ViewFrame } from './frame.tsx';
import { MicView } from './mic.tsx';
import { PanelView, PlainView } from './plain.tsx';
import { SensorView } from './sensor.tsx';
import type { ViewProps } from './types.ts';

/** The capabilities with a view of their own. */
export const VIEWS: Readonly<Record<string, ComponentType<ViewProps>>> = {
  'fr.camera': CameraView,
  'fr.audio_in': MicView,
  'fr.sensor': SensorView,
};

export interface InstrumentViewProps {
  /** An alias or `id:<device id>`. */
  device: string;
  /** Its name as it was last known, while the hub has not answered. */
  alias?: string;
  instance: string;
  /** The place's own buttons, once the instrument is known. */
  actions?: (i: { detail: DeviceDetail; inst: InstanceView } | null) => ReactNode;
  onSwitch?: (instance: string) => void;
}

function Shown({ detail, inst, cap, instances, actions, onSwitch }: { detail: DeviceDetail; inst: InstanceView; cap: CatalogCapability; instances: readonly InstanceView[]; actions: ReactNode; onSwitch: ((i: string) => void) | undefined }) {
  const props = usePanelProps(detail, inst, cap, instances);
  const View = VIEWS[cap.name] ?? (PANELS[cap.name] ? PanelView : PlainView);
  return <View {...props} auto actions={actions} {...(onSwitch ? { onSwitch } : {})} />;
}

export function InstrumentView({ device, alias, instance, actions, onSwitch }: InstrumentViewProps) {
  const q = useOp('device_get', { device }, { refetchInterval: 10_000 });
  const d = q.data;
  const { instances, rows, pending } = useInstrumentRows(d);
  const row = rows.find((r) => r.inst.name === instance);
  if (d && row?.cap) {
    return <Shown key={`${d.device_id}/${instance}`} detail={d} inst={row.inst} cap={row.cap} instances={instances} actions={actions?.({ detail: d, inst: row.inst })} onSwitch={onSwitch} />;
  }
  const say = (word: string, line: string | null, bead: KeptWords['bead']): KeptWords => ({ word, line, bead, since: false, start: false });
  const names = rows.filter((r) => !NOT_INSTRUMENTS.includes(r.inst.cap)).map((r) => r.inst.name);
  const words =
    q.error instanceof OpError && q.error.code === 'NOT_FOUND'
      ? say('no such device', 'It may have been renamed or forgotten.', 'fault')
      : q.error && !d
        ? say('the hub does not answer', null, 'offline')
        : !d || pending
          ? say('opening', null, 'idle')
          : row
            ? say('not known here', `This dashboard’s catalog does not know ${row.inst.cap}.`, 'fault')
            : say(`no ${instance} here`, names.length ? `It has ${names.join(', ')}.` : 'It has told the hub of no instrument yet.', 'fault');
  return (
    <ViewFrame alias={d?.alias ?? alias ?? device} instance={instance} kind="none" words={words} actions={actions?.(null)}>
      <div className="view-picture" />
    </ViewFrame>
  );
}
