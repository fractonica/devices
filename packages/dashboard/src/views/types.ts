import type { CapPanelProps } from '../pages/device/panels.ts';

/** What every view is given: an instrument's panel props, and what its place needs of it. */
export interface ViewProps extends CapPanelProps {
  /** Start by itself (a window, the wall); false on the instrument's page, where START does. */
  auto: boolean;
  /** The place's own buttons, in the view's head. */
  actions?: React.ReactNode;
  /** Shows another instrument of the device in the view's place (the other camera). Absent: the page cannot. */
  onSwitch?: (instance: string) => void;
}

/** The registry's tag of a device that is an app on a phone (the hub's registry/store.ts TAG_APP). */
export const isPhone = (d: { tags?: readonly string[] }): boolean => d.tags?.includes('app') === true;
