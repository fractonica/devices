// APPS, route `/apps` (design device-apps-d2 §6): the apps as icons, each the way to its own page (app-page.tsx), and
// making another one. What runs where belongs to the devices: a device's Apps page (device/page-apps.tsx) launches.

import './apps.css';

import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { DEVICE_APP_KINDS, type DeviceAppKindName } from '@fractonica/protocol/client';

import { useAct, useOp } from '../hooks.ts';
import { APPS_REFRESH, kindTitle } from '../state/device-apps.ts';
import { Button, ButtonRow, ErrorLine, Page, Pending, Section, Select, TextField } from '../ui/index.ts';
import { AppGrid, AppTile, isEmpty } from './shared/app-icon.tsx';

function MakeApp({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<DeviceAppKindName>('reader');
  const [title, setTitle] = useState('');
  const make = useAct('device_app_make', { refresh: APPS_REFRESH });
  const navigate = useNavigate();
  return (
    <Section title="New app" body="loose">
      <form
        className="apps-make"
        onSubmit={(e) => {
          e.preventDefault();
          make.mutate({ kind, title: title.trim() }, { onSuccess: (made) => void navigate({ to: '/apps/$app' as never, params: { app: made.app } as never }) });
        }}
      >
        <Select label="Kind" value={kind} onChange={(v) => setKind(v as DeviceAppKindName)} options={DEVICE_APP_KINDS.map((k) => ({ value: k.kind, label: k.title }))} note={DEVICE_APP_KINDS.find((k) => k.kind === kind)?.about} />
        <TextField label="Name" value={title} onChange={setTitle} maxLength={40} placeholder="Night poems" autoFocus />
        <ButtonRow>
          <Button type="submit" variant="primary" disabled={!title.trim()} busy={make.isPending} data-action="app-make">
            Make
          </Button>
          <Button variant="quiet" onClick={onDone}>
            Cancel
          </Button>
        </ButtonRow>
      </form>
    </Section>
  );
}

export function AppsPage() {
  const [making, setMaking] = useState(false);
  const q = useOp('device_app_list', {}, { refetchInterval: 5000 });
  if (!q.data) {
    return <Page title="Apps">{q.error ? <ErrorLine error={q.error} what="The apps" /> : <Pending what="the apps" />}</Page>;
  }
  const { apps } = q.data;
  return (
    <Page title="Apps">
      <AppGrid label="Apps">
        {apps.map((app) => {
          const word = isEmpty(app) ? 'not set up' : app.app === app.kind ? undefined : kindTitle(app.kind);
          return <AppTile key={app.app} id={app.app} kind={app.kind} title={app.title} word={word} to="/apps/$app" params={{ app: app.app }} />;
        })}
        <AppTile id="+" kind="new" title="New app" onClick={() => setMaking(true)} />
      </AppGrid>
      {making ? <MakeApp onDone={() => setMaking(false)} /> : null}
    </Page>
  );
}
