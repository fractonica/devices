// One instrument in a window of its own, route `/view/$id/$instance` (design phone-p1 D9): no rail, no page around it,
// nothing but the view. The window's size and place are kept in this browser for the instrument
// (state/view-window.ts); `fr view` opens the same address.

import { useNavigate, useParams } from '@tanstack/react-router';
import { useEffect } from 'react';

import { useLive, useOp } from '../hooks.ts';
import { store } from '../runtime.ts';
import { PLACES_KEY, windowName, withPlace } from '../state/view-window.ts';
import { Bead, Button, useHubText } from '../ui/index.ts';
import { InstrumentView } from '../views/instrument-view.tsx';
import { OnTop } from '../views/on-top.tsx';
import { keep, kept } from '../views/open.tsx';
import '../views/views.css';

/** Moving a window tells the page nothing, so its place is looked at this often. */
const LOOK_MS = 2000;

/** Keeps this window's place for the instrument; only in a window that was opened for it, never in a browser's tab. */
function useKeepPlace(deviceId: string | undefined, instance: string): void {
  useEffect(() => {
    if (!deviceId || !window.name.startsWith(windowName('', '').slice(0, -1))) {
      return;
    }
    // it shows this instrument now, so pressing WINDOW on that one brings this window forward
    window.name = windowName(deviceId, instance);
    const look = () => {
      if (document.visibilityState === 'visible') {
        keep(PLACES_KEY, withPlace(kept(PLACES_KEY), deviceId, instance, { width: innerWidth, height: innerHeight, left: screenX, top: screenY }));
      }
    };
    const t = setInterval(look, LOOK_MS);
    addEventListener('pagehide', look);
    return () => {
      clearInterval(t);
      removeEventListener('pagehide', look);
    };
  }, [deviceId, instance]);
}

/** What a press here failed with: this window has no stack of toasts, and the hub's other news are not its own. */
function Failure() {
  const say = useHubText();
  const t = useLive((s) => s.toasts.findLast((x) => !x.job_id && (x.tone === 'bad' || x.tone === 'warn')));
  return t ? (
    <p className="view-made" role="alert" data-failure="">
      <Bead state="fault" />
      <span>{say(t.title)}</span>
      {t.body ? <span>{say(t.body)}</span> : null}
      <Button variant="quiet" onClick={() => store.getState().dismiss(t.id)}>
        Dismiss
      </Button>
    </p>
  ) : null;
}

export function ViewPage() {
  const { id = '', instance = '' } = useParams({ strict: false }) as { id?: string; instance?: string };
  const navigate = useNavigate();
  const q = useOp('device_get', { device: id });
  const alias = q.data?.alias ?? id;
  useEffect(() => {
    document.title = `${alias} · ${instance}`;
  }, [alias, instance]);
  useKeepPlace(q.data?.device_id, instance);
  // the readiness contract with tools/dash-shoot.mjs, as the shell's
  useEffect(() => {
    if (q.data || q.error) {
      document.documentElement.dataset.ready = '1';
    }
  }, [q.data, q.error]);
  return (
    <main className="view-page">
      <OnTop>
        {(top) => (
          <InstrumentView
            device={id}
            instance={instance}
            actions={() => top}
            onSwitch={(next) => void navigate({ to: '/view/$id/$instance', params: { id, instance: next }, replace: true })}
          />
        )}
      </OnTop>
      <Failure />
    </main>
  );
}
