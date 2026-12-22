// A view in a window of its own (design phone-p1 D9): WINDOW opens `#/view/<device>/<instrument>` where it was last, and
// an instrument has one window: pressing it again brings that one forward.

import { useNavigate } from '@tanstack/react-router';

import { store, hubClock } from '../runtime.ts';
import { PLACES_KEY, placeOf, viewPath, windowFeatures, windowName } from '../state/view-window.ts';
import { Button } from '../ui/index.ts';
import { putOnWall } from './walls.ts';

export interface Viewed {
  deviceId: string;
  alias: string;
  instance: string;
  cap: string;
}

/** What this browser keeps under `key`, or null (a private window: nothing). */
export function kept(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // remembering is a convenience
  }
}

/** Opens (or brings forward) the instrument's window; called from a press. False when the browser refused it. */
export function openWindow(v: Viewed): boolean {
  const name = windowName(v.deviceId, v.instance);
  const w = window.open(`${location.pathname}#${viewPath(v.alias, v.instance)}`, name, windowFeatures(placeOf(kept(PLACES_KEY), v.deviceId, v.instance), v.cap));
  w?.focus();
  return w !== null;
}

export function WindowButton({ view }: { view: Viewed }) {
  return (
    <Button
      variant="quiet"
      data-action="window"
      aria-label={`Open ${view.alias} ${view.instance} in a window of its own`}
      onClick={() => {
        if (!openWindow(view)) {
          store.getState().toast({ tone: 'warn', title: 'The browser did not open the window', body: 'Allow this page to open windows, then press it again.' }, hubClock.now());
        }
      }}
    >
      Window
    </Button>
  );
}

/** Puts the instrument on the wall and goes there. */
export function WallButton({ view }: { view: Viewed }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="quiet"
      data-action="wall"
      aria-label={`Put ${view.alias} ${view.instance} on the wall`}
      onClick={() => {
        putOnWall([{ device: view.deviceId, alias: view.alias, instance: view.instance }]);
        void navigate({ to: '/wall' });
      }}
    >
      On the wall
    </Button>
  );
}
