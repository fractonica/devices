// THE WALL, route `/wall` (design phone-p1 D10): several instruments' views on one page, for one screen or a phone.
// ARRANGE opens what changes it: which instruments show, their order and width, and other walls by name. A wall is
// kept in this browser (state/wall.ts). An agent's or a terminal's `view_open` puts views on it while it is open: the
// hub tells the pages that ask for its `view.open` event by name.

import './wall.css';

import { useEffect, useState } from 'react';

import type { HubEvent } from '@fractonica/protocol/client';

import { useOp } from '../hooks.ts';
import { live } from '../runtime.ts';
import { usePresence } from '../shell/link.ts';
import { byPresenceThenAlias } from '../state/device-link.ts';
import { currentWall, dropWall, moveView, newWall, removeView, renameWall, showWall, switchView, viewKey, WALL_MAX, WALL_NAME_MAX, wallNameError, type WallView, widen } from '../state/wall.ts';
import { Button, ButtonRow, Chip, ChipRow, EmptyState, ErrorLine, Page, Pending, Section, Select, TextField } from '../ui/index.ts';
import { InstrumentView } from '../views/instrument-view.tsx';
import { WindowButton } from '../views/open.tsx';
import { changeWalls, putOnWall, useWalls } from '../views/walls.ts';
import { useInstrumentRows } from './device/use-instruments.ts';

/** The views an event of view_open names. */
function viewsOf(e: HubEvent): WallView[] {
  const vs = e.type === 'view.open' ? (e.fields as { views?: unknown }).views : null;
  return (Array.isArray(vs) ? (vs as WallView[]) : []).filter((v) => typeof v?.device === 'string' && typeof v.instance === 'string').map((v) => ({ device: v.device, alias: String(v.alias ?? v.device), instance: v.instance }));
}

/** While the wall is open it takes the views somebody opens from elsewhere. */
function useOpened(): void {
  useEffect(() => {
    const off = live.listen({
      events: (batch, { snapshot, backfill }) => {
        const views = snapshot || backfill ? [] : batch.flatMap(viewsOf);
        if (views.length) {
          putOnWall(views);
        }
      },
    });
    live.subscribe('wall', { events: { types: 'view.open' } });
    return () => {
      live.unsubscribe('wall');
      off();
    };
  }, []);
}

/** The instruments of one device as chips: pressed, it is on the wall. */
function Pick({ on }: { on: ReadonlySet<string> }) {
  const said = usePresence();
  const q = useOp('device_list', {});
  const devices = (q.data?.devices ?? []).slice().sort(byPresenceThenAlias);
  const [chosen, setChosen] = useState<string | null>(null);
  const id = chosen ?? devices[0]?.device_id;
  const detail = useOp('device_get', { device: `id:${id ?? ''}` }, { enabled: !!id });
  const { instruments, pending } = useInstrumentRows(detail.data);
  if (q.error && !q.data) {
    return <ErrorLine error={q.error} what="The device list" />;
  }
  if (!q.data) {
    return <Pending what="the registry" />;
  }
  if (!devices.length) {
    return <p className="ash">The hub knows no device yet.</p>;
  }
  const alias = detail.data?.alias ?? '';
  return (
    <div className="wall-pick">
      <Select
        label="Device"
        value={id ?? ''}
        onChange={setChosen}
        options={devices.map((d) => ({ value: d.device_id, label: said(d.presence) === 'online' ? d.alias : `${d.alias} · ${said(d.presence) === 'offline' ? 'offline' : 'not known'}` }))}
      />
      {!detail.data || pending ? (
        <Pending what="its instruments" />
      ) : (
        <ChipRow label={`Instruments of ${alias}`}>
          {instruments.map(({ inst }) => {
            const v = { device: detail.data.device_id, alias, instance: inst.name };
            const pressed = on.has(viewKey(v));
            return (
              <Chip key={inst.name} pressed={pressed} onToggle={() => (pressed ? changeWalls((w) => removeView(w, viewKey(v))) : putOnWall([v]))}>
                {inst.name}
              </Chip>
            );
          })}
        </ChipRow>
      )}
    </div>
  );
}

/** A name for a new wall, or for the one that shows. */
function NameForm({ what, start, error, onName, onDone }: { what: string; start: string; error: (name: string) => string | null; onName: (name: string) => void; onDone: () => void }) {
  const [name, setName] = useState(start);
  const why = error(name);
  return (
    <form
      className="wall-name"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why) {
          onName(name);
          onDone();
        }
      }}
    >
      <TextField label="Name" value={name} onChange={setName} maxLength={WALL_NAME_MAX} error={name && name !== start ? why : null} autoFocus />
      <ButtonRow>
        <Button type="submit" disabled={why !== null || name === start}>
          {what}
        </Button>
        <Button variant="quiet" onClick={onDone}>
          Cancel
        </Button>
      </ButtonRow>
    </form>
  );
}

export function WallPage() {
  const walls = useWalls();
  const wall = currentWall(walls);
  const [arranging, setArranging] = useState(false);
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);
  useOpened();
  const on = new Set(wall.views.map(viewKey));
  const n = wall.views.length;
  const count = n === 0 ? 'empty' : n === WALL_MAX ? 'full' : n === 1 ? 'one view' : `${n} views`;
  return (
    <Page
      title="Wall"
      sub={walls.walls.length > 1 ? `${wall.name} · ${count}` : count}
      documentTitle={wall.name === 'wall' ? 'wall' : `wall · ${wall.name}`}
      actions={
        <Button onClick={() => setArranging((a) => !a)} aria-pressed={arranging} data-action="arrange">
          {arranging ? 'Done' : 'Arrange'}
        </Button>
      }
    >
      {walls.walls.length > 1 ? (
        <ChipRow label="Walls">
          {walls.walls.map((w, i) => (
            <Chip key={w.name} pressed={i === walls.at} onToggle={() => changeWalls((x) => showWall(x, i))}>
              {w.name}
            </Chip>
          ))}
        </ChipRow>
      ) : null}
      {arranging || !n ? (
        <Section title="Show" body="loose">
          <Pick on={on} />
          {arranging ? (
            naming ? (
              <NameForm
                key={naming}
                what={naming === 'new' ? 'Begin it' : 'Rename'}
                start={naming === 'new' ? '' : wall.name}
                error={(name) => wallNameError(walls, name, naming === 'new' ? null : walls.at)}
                onName={(name) => changeWalls((w) => (naming === 'new' ? newWall(w, name) : renameWall(w, name)))}
                onDone={() => setNaming(null)}
              />
            ) : (
              <ButtonRow>
                <Button variant="quiet" onClick={() => setNaming('new')} data-action="new-wall">
                  Another wall
                </Button>
                <Button variant="quiet" onClick={() => setNaming('rename')}>
                  Rename this one
                </Button>
                <Button variant="quiet" onClick={() => changeWalls(dropWall)} confirm={walls.walls.length > 1 ? `Remove the wall ${wall.name}?` : 'Take everything off?'} confirmLabel="Yes" cancelLabel="Keep it" disabled={walls.walls.length === 1 && !n}>
                  {walls.walls.length > 1 ? 'Remove this one' : 'Empty it'}
                </Button>
              </ButtonRow>
            )
          ) : null}
        </Section>
      ) : null}
      {n ? (
        <ul className="wall" data-count={n}>
          {wall.views.map((v, i) => {
            const key = viewKey(v);
            return (
              <li key={key} className="wall-tile" data-wide={v.wide ? '' : undefined} data-tile={`${v.alias}/${v.instance}`}>
                {arranging ? (
                  <ButtonRow>
                    <Button variant="quiet" disabled={i === 0} onClick={() => changeWalls((w) => moveView(w, key, -1))} aria-label={`Move ${v.alias} ${v.instance} earlier`}>
                      ‹
                    </Button>
                    <Button variant="quiet" disabled={i === n - 1} onClick={() => changeWalls((w) => moveView(w, key, 1))} aria-label={`Move ${v.alias} ${v.instance} later`}>
                      ›
                    </Button>
                    <Button variant="quiet" onClick={() => changeWalls((w) => widen(w, key))} aria-pressed={v.wide === true} className="wall-widen">
                      {v.wide ? 'Smaller' : 'Larger'}
                    </Button>
                    <Button variant="quiet" onClick={() => changeWalls((w) => removeView(w, key))} data-action="take-off">
                      Take off
                    </Button>
                  </ButtonRow>
                ) : null}
                <InstrumentView
                  device={`id:${v.device}`}
                  alias={v.alias}
                  instance={v.instance}
                  actions={(it) => (it ? <WindowButton view={{ deviceId: it.detail.device_id, alias: it.detail.alias, instance: it.inst.name, cap: it.inst.cap }} /> : null)}
                  onSwitch={(next) => changeWalls((w) => switchView(w, key, next))}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState title="Nothing on this wall yet">Choose a device above and press its instruments: each shows here, live.</EmptyState>
      )}
    </Page>
  );
}
