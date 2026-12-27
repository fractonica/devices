// /devices/$id/apps (design device-apps-d2 §6): the apps of this device's screen: what runs on it, with Close and Shut
// down, and every app of the hub as an icon that launches it here. Only a device whose screen is a page has it.

import '../apps.css';

import { Link } from '@tanstack/react-router';

import type { DeviceAppInfo, DeviceAppRun } from '@fractonica/protocol/client';

import type { DeviceDetail } from '../../api/types.ts';
import { useAct, useOp } from '../../hooks.ts';
import { APPS_REFRESH, runWord } from '../../state/device-apps.ts';
import { Button, Caps, EmptyState, ErrorLine, Pending, Row, Section } from '../../ui/index.ts';
import { AppGrid, AppIcon, AppTile, isEmpty } from '../shared/app-icon.tsx';
import { RunTime } from '../shared/run-time.tsx';
import { DeviceFrame } from './frame.tsx';

interface Screen {
  device: string;
  alias: string;
  instance: string;
  online: boolean;
}

function RunRow({ run, app, screen, titles }: { run: DeviceAppRun; app: DeviceAppInfo | undefined; screen: Screen; titles: ReadonlyMap<string, string> }) {
  const launch = useAct('device_app_launch', { refresh: APPS_REFRESH });
  const close = useAct('device_app_close', { refresh: APPS_REFRESH });
  const shutdown = useAct('device_app_shutdown', { refresh: APPS_REFRESH });
  const to = { device: `id:${screen.device}`, app: run.app, instance: screen.instance };
  const have = (r: { have?: number; of?: number; note?: string }) => [r.of ? `${r.have ?? 0} of ${r.of} on the device` : '', r.note ?? ''].filter(Boolean).join(' · ');
  const parts = (run.parts ?? []).map((p) => [titles.get(p.app) ?? p.app, have(p)].filter(Boolean).join(': '));
  return (
    <Row
      id={`run-${run.app}`}
      lead={<AppIcon kind={app?.kind ?? run.app} />}
      bead={!screen.online ? 'offline' : run.state === 'front' ? 'online' : 'waiting'}
      beadLabel={screen.online ? run.state : 'offline'}
      name={
        <Link to={'/apps/$app' as never} params={{ app: run.app } as never} className="apps-link">
          {app?.title ?? run.app}
        </Link>
      }
      value={runWord(run, screen.online)}
      extra={
        run.woken || run.wakes || run.of || run.note || parts.length ? (
          <>
            <RunTime run={run} />
            {(run.woken || run.wakes) && (run.of || run.note || parts.length) ? ' · ' : ''}
            {[have(run), ...parts].filter(Boolean).join(' · ')}
          </>
        ) : undefined
      }
      actions={
        <>
          {run.state === 'front' ? (
            <Button busy={close.isPending} data-action="close" onClick={() => close.mutate(to)}>
              Close
            </Button>
          ) : (
            <Button disabled={!screen.online} busy={launch.isPending} data-action="show" onClick={() => launch.mutate(to)}>
              Show
            </Button>
          )}
          <Button variant="quiet" busy={shutdown.isPending} data-action="shutdown" onClick={() => shutdown.mutate(to)}>
            Shut down
          </Button>
        </>
      }
    />
  );
}

function LaunchTile({ app, screen, run }: { app: DeviceAppInfo; screen: Screen; run: DeviceAppRun | undefined }) {
  const launch = useAct('device_app_launch', { refresh: APPS_REFRESH });
  const common = { id: app.app, kind: app.kind, title: app.title };
  if (isEmpty(app)) {
    return <AppTile {...common} word="set it up" to="/apps/$app" params={{ app: app.app }} says={`Set up ${app.title}`} />;
  }
  const front = run?.state === 'front';
  return (
    <AppTile
      {...common}
      word={launch.isPending ? 'coming' : front ? 'on the screen' : run?.state === 'background' ? 'in the background' : undefined}
      lit={front}
      disabled={!screen.online || front}
      busy={launch.isPending}
      says={front ? `${app.title}, on the screen` : `Launch ${app.title}`}
      onClick={() => launch.mutate({ device: `id:${screen.device}`, app: app.app, instance: screen.instance })}
    />
  );
}

function ScreenApps({ screen, apps, running, named }: { screen: Screen; apps: readonly DeviceAppInfo[]; running: readonly DeviceAppRun[]; named: boolean }) {
  const runs = running.filter((r) => r.device === screen.device && r.instance === screen.instance && r.state !== 'off').sort((a, b) => Number(b.state === 'front') - Number(a.state === 'front'));
  const titles = new Map(apps.map((a) => [a.app, a.title]));
  const aside = named ? <Caps>{screen.instance}</Caps> : undefined;
  return (
    <>
      <Section title="Running" aside={aside}>
        {runs.map((r) => (
          <RunRow key={r.app} run={r} app={apps.find((a) => a.app === r.app)} screen={screen} titles={titles} />
        ))}
        {runs.length ? null : <p className="apps-about">No app. The clock is on the screen.</p>}
      </Section>
      <Section title="Start an app" aside={aside} body="loose">
        {screen.online ? null : <p className="apps-about">{screen.alias} is away: apps can be started once it is back.</p>}
        <AppGrid label={`Apps for ${screen.alias}`}>
          {apps.map((a) => (
            <LaunchTile key={a.app} app={a} screen={screen} run={runs.find((r) => r.app === a.app)} />
          ))}
        </AppGrid>
      </Section>
    </>
  );
}

function DeviceApps({ detail }: { detail: DeviceDetail }) {
  const q = useOp('device_app_list', {}, { refetchInterval: 3000 });
  if (!q.data) {
    return q.error ? <ErrorLine error={q.error} what="The apps" /> : <Pending what="its apps" />;
  }
  const screens = q.data.screens.filter((s) => s.device === detail.device_id);
  if (!screens.length) {
    return <EmptyState title="No screen for apps">Apps run on the screen of a browser, a phone or a tablet that is paired as a device.</EmptyState>;
  }
  return (
    <>
      {screens.map((s) => (
        <ScreenApps key={s.instance} screen={s} apps={q.data.apps} running={q.data.running} named={screens.length > 1} />
      ))}
    </>
  );
}

export function DeviceAppsPage() {
  return <DeviceFrame section="apps">{(d) => <DeviceApps detail={d} />}</DeviceFrame>;
}
