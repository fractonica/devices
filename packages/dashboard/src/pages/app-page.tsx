// An app's own page, route `/apps/$app` (design device-apps-d2 §6): what it shows, the devices it runs on, how it is
// set. It is launched, closed and shut down on a device's Apps page, to which every device here is a link.

import './apps.css';
import './device.css';

import { Link, useNavigate, useParams } from '@tanstack/react-router';

import type { DeviceAppInfo } from '@fractonica/protocol/client';

import { useAct, useOp } from '../hooks.ts';
import { APPS_REFRESH, type AppPlace, kindTitle, placesOf, placeWord } from '../state/device-apps.ts';
import { Button, ButtonRow, Caps, Disclosure, EmptyState, engrave, ErrorLine, Page, Pending, Row, Section } from '../ui/index.ts';
import { RunTime } from './shared/run-time.tsx';
import { AppSettings, MixerEditor, SettingField, settingsOfKind } from './app-settings.tsx';
import { WakeEditor } from './app-marks.tsx';
import { AppIcon } from './shared/app-icon.tsx';

function Back() {
  return (
    <Link to={'/apps' as never} className="dev-back caps" data-back="apps">
      {engrave('← all apps')}
    </Link>
  );
}

/** What it shows: the folder or file it is given, with the first texts found there; of a Mixer its program. */
function Content({ app, apps }: { app: DeviceAppInfo; apps: readonly DeviceAppInfo[] }) {
  const paths = settingsOfKind(app.kind).filter((s) => s.kind === 'path' || s.kind === 'marks');
  const sample = app.content?.sample ?? [];
  if (app.kind === 'mixer') {
    return (
      <Section title="What it shows" id="content">
        <MixerEditor app={app} apps={apps} />
      </Section>
    );
  }
  return paths.length ? (
    <Section title="What it shows" id="content">
      {paths.map((s) => (
        <SettingField key={s.name} app={app} s={s} />
      ))}
      {sample.length ? (
        <Disclosure title="The first texts" aside={app.content?.fields?.length ? <Caps>{`fields: ${app.content.fields.slice(0, 8).join(', ')}`}</Caps> : undefined}>
          {sample.map((t, i) => (
            <p key={i} className="apps-sample">
              {t.text}
              {t.by ? <span className="ash"> · {t.by}</span> : null}
            </p>
          ))}
        </Disclosure>
      ) : null}
    </Section>
  ) : null;
}

function RunningOn({ places, titles, screens }: { places: readonly AppPlace[]; titles: ReadonlyMap<string, string>; screens: readonly { device: string; alias: string; online: boolean }[] }) {
  const here = [...new Set(screens.filter((s) => s.online).map((s) => s.alias))];
  return (
    <Section title="Running on" id="running">
      {places.map((p) => (
        <Row
          key={`${p.run.device}/${p.run.instance}/${p.run.app}`}
          id={`on-${p.run.alias}`}
          bead={p.run.there === false ? 'offline' : p.run.state === 'front' ? 'online' : 'waiting'}
          beadLabel={p.run.there === false ? 'offline' : p.run.state}
          name={p.run.alias}
          value={placeWord(p, titles)}
          extra={<RunTime run={p.run} />}
          to="/devices/$id/apps"
          params={{ id: p.run.alias }}
        />
      ))}
      {places.length ? null : (
        <p className="apps-about">
          {here.length ? 'No device. Start it on the Apps page of one: ' : 'No device, and none with a screen for it is here now. A browser, a phone or a tablet becomes one when it is paired: Devices, Pair.'}
          {here.map((alias, i) => (
            <span key={alias}>
              {i ? ', ' : ''}
              <Link to={'/devices/$id/apps' as never} params={{ id: alias } as never} className="apps-link">
                {alias}
              </Link>
            </span>
          ))}
        </p>
      )}
    </Section>
  );
}

export function AppPage() {
  const { app: name = '' } = useParams({ strict: false }) as { app?: string };
  const navigate = useNavigate();
  const remove = useAct('device_app_remove', { refresh: APPS_REFRESH });
  // The apps speak of themselves every few seconds; there is no event for it.
  const q = useOp('device_app_list', {}, { refetchInterval: 3000 });
  const app = q.data?.apps.find((a) => a.app === name);
  if (!q.data || !app) {
    return (
      <Page title={name}>
        <div className="dev-page">
          <Back />
          {q.data ? <EmptyState title={`No app called ${name}`}>It may have been removed. The apps this hub has are on the Apps page.</EmptyState> : q.error ? <ErrorLine error={q.error} what="The app" /> : <Pending what={name} />}
        </div>
      </Page>
    );
  }
  const { apps, running, screens } = q.data;
  const first = app.app === app.kind;
  return (
    <Page title={app.title} sub={first ? undefined : `${kindTitle(app.kind)} · ${app.app}`} documentTitle={`${app.title} · app`}>
      <div className="dev-page" data-app-page={app.app} key={app.app}>
        <Back />
        <div className="apps-head">
          <span className="apps-tile-icon">
            <AppIcon kind={app.kind} size={44} />
          </span>
          <p className="apps-about">{app.about}</p>
        </div>
        <Content app={app} apps={apps} />
        {settingsOfKind(app.kind).map((s) =>
          s.kind === 'wake' ? (
            <Section key={s.name} title={s.title} id="wake">
              <WakeEditor app={app} s={s} />
            </Section>
          ) : null,
        )}
        <RunningOn places={placesOf(app.app, running)} titles={new Map(apps.map((a) => [a.app, a.title]))} screens={screens} />
        <Section title="Settings" id="settings" body="loose">
          <AppSettings app={app} />
          {first ? null : (
            <ButtonRow>
              <Button variant="quiet" busy={remove.isPending} data-action="app-remove" onClick={() => remove.mutate({ app: app.app }, { onSuccess: () => void navigate({ to: '/apps' as never }) })}>
                Remove this app
              </Button>
            </ButtonRow>
          )}
        </Section>
      </div>
    </Page>
  );
}
