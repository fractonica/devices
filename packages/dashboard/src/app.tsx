// The dashboard's routes (spec 08 §8.9; stage 4): TanStack Router on a hash history, so the hub serves one index.html
// and needs no SPA fallback (D10). Every page but a view's window sits in the shell (shell/shell.tsx). One file per page
// under pages/:
//
//   /                      pages/hub.tsx        HubPage
//   /feed                  pages/feed.tsx       FeedPage          (one timeline: the journal and what the boards were asked for)
//   /devices               pages/devices.tsx    DevicesPage
//   /devices/$id           pages/device.tsx     DevicePage        (an alias or a device id: its instruments; ?log=1 → activity)
//   /devices/$id/wiring    pages/device/page-wiring.tsx   DeviceWiringPage   (which GPIO each instrument uses)
//   /devices/$id/activity  pages/device/page-activity.tsx DeviceActivityPage (events; ?log=1 opens the log)
//   /devices/$id/facts     pages/device/page-facts.tsx    DeviceFactsPage    (link, time, build, registry)
//   /devices/$id/engineering  page-engineering.tsx        DeviceEngineeringPage (diagnostics, commands, raw)
//   /devices/$id/$instance pages/device/page-lens.tsx     DeviceLensPage     (one instrument's page)
//   /wall                  pages/wall.tsx       WallPage          (several instruments' views on one page)
//   /apps                  pages/apps.tsx       AppsPage          (the apps of screens that are pages, as icons; making one)
//   /apps/$app             pages/app-page.tsx   AppPage           (one app: what it shows, where it runs, its settings)
//   /devices/$id/apps      page-apps.tsx        DeviceAppsPage    (what runs on this screen; launch, close, shut down)
//   /view/$id/$instance    pages/view.tsx       ViewPage          (one instrument in a window of its own: no shell)
//   /provision             pages/provision.tsx  ProvisionPage
//   /provision/$job        pages/provision.tsx  ProvisionPage     (resumes a provisioning job)
//   /live                  pages/live.tsx       LivePage
//   /bench                 pages/bench.tsx      BenchPage
//   /settings              pages/settings.tsx   SettingsPage      (health)
//   /settings/$section     pages/settings.tsx   SettingsPage      (health networks ports agents storage about)
//   /ui                    pages/specimen.tsx   SpecimenPage      (every primitive; not on the rail)
//
// The old routes (/device/$alias, /ports, /builds, /network, /agents) redirect to their new homes, so a bookmark or a
// link the CLI printed still lands: builds and their artifacts are Provision › Firmware (/provision?view=firmware).

import { createHashHistory, createRootRoute, createRoute, createRouter, lazyRouteComponent, redirect } from '@tanstack/react-router';

import { HubPage } from './pages/hub.tsx';
import { Shell } from './shell/shell.tsx';

// The Hub page is in the main chunk (it is the first page); every other page is its own chunk, loaded on first visit.
const AppsPage = lazyRouteComponent(() => import('./pages/apps.tsx'), 'AppsPage');
const AppPage = lazyRouteComponent(() => import('./pages/app-page.tsx'), 'AppPage');
const BenchPage = lazyRouteComponent(() => import('./pages/bench.tsx'), 'BenchPage');
const DevicePage = lazyRouteComponent(() => import('./pages/device.tsx'), 'DevicePage');
const DeviceActivityPage = lazyRouteComponent(() => import('./pages/device/page-activity.tsx'), 'DeviceActivityPage');
const DeviceAppsPage = lazyRouteComponent(() => import('./pages/device/page-apps.tsx'), 'DeviceAppsPage');
const DeviceEngineeringPage = lazyRouteComponent(() => import('./pages/device/page-engineering.tsx'), 'DeviceEngineeringPage');
const DeviceFactsPage = lazyRouteComponent(() => import('./pages/device/page-facts.tsx'), 'DeviceFactsPage');
const DeviceLensPage = lazyRouteComponent(() => import('./pages/device/page-lens.tsx'), 'DeviceLensPage');
const DeviceWiringPage = lazyRouteComponent(() => import('./pages/device/page-wiring.tsx'), 'DeviceWiringPage');
const DevicesPage = lazyRouteComponent(() => import('./pages/devices.tsx'), 'DevicesPage');
const FeedPage = lazyRouteComponent(() => import('./pages/feed.tsx'), 'FeedPage');
const LivePage = lazyRouteComponent(() => import('./pages/live.tsx'), 'LivePage');
const ProvisionPage = lazyRouteComponent(() => import('./pages/provision.tsx'), 'ProvisionPage');
const SettingsPage = lazyRouteComponent(() => import('./pages/settings.tsx'), 'SettingsPage');
const SpecimenPage = lazyRouteComponent(() => import('./pages/specimen.tsx'), 'SpecimenPage');
const ViewPage = lazyRouteComponent(() => import('./pages/view.tsx'), 'ViewPage');
const WallPage = lazyRouteComponent(() => import('./pages/wall.tsx'), 'WallPage');

const root = createRootRoute({});
/** The pages with the rail around them. */
const shell = createRoute({ getParentRoute: () => root, id: 'shell', component: Shell });
const parent = () => shell;
/** An old path: redirects to its new home. */
const moved = (path: string, to: string, params?: (p: Record<string, string>) => Record<string, string>, search?: Record<string, string>) =>
  createRoute({
    getParentRoute: parent,
    path,
    beforeLoad: ({ params: p }) => {
      throw redirect({ to: to as never, params: (params ? params(p as Record<string, string>) : undefined) as never, search: search as never, replace: true });
    },
  });

const inShell = shell.addChildren([
  createRoute({ getParentRoute: parent, path: '/', component: HubPage }),
  createRoute({ getParentRoute: parent, path: '/feed', component: FeedPage }),
  createRoute({ getParentRoute: parent, path: '/devices', component: DevicesPage }),
  createRoute({
    getParentRoute: parent,
    path: '/devices/$id',
    component: DevicePage,
    // Provision's old "Open its log" link (/devices/$id?log=1): the log is on the device's Activity page now
    beforeLoad: ({ params, search }) => {
      if ((search as Record<string, unknown>).log !== undefined) {
        throw redirect({ to: '/devices/$id/activity', params: params as never, search: { log: 1 } as never, replace: true });
      }
    },
  }),
  // the device's sub-pages (DEVICE-SPEC §1.1); the static words rank above $instance, and no instance may take one
  // (pages/device/frame.tsx RESERVED_SEGMENTS)
  createRoute({ getParentRoute: parent, path: '/devices/$id/apps', component: DeviceAppsPage }),
  createRoute({ getParentRoute: parent, path: '/devices/$id/wiring', component: DeviceWiringPage }),
  createRoute({ getParentRoute: parent, path: '/devices/$id/activity', component: DeviceActivityPage }),
  createRoute({ getParentRoute: parent, path: '/devices/$id/facts', component: DeviceFactsPage }),
  createRoute({ getParentRoute: parent, path: '/devices/$id/engineering', component: DeviceEngineeringPage }),
  createRoute({ getParentRoute: parent, path: '/devices/$id/$instance', component: DeviceLensPage }),
  createRoute({ getParentRoute: parent, path: '/wall', component: WallPage }),
  createRoute({ getParentRoute: parent, path: '/apps', component: AppsPage }),
  createRoute({ getParentRoute: parent, path: '/apps/$app', component: AppPage }),
  createRoute({ getParentRoute: parent, path: '/provision', component: ProvisionPage }),
  createRoute({ getParentRoute: parent, path: '/provision/$job', component: ProvisionPage }),
  createRoute({ getParentRoute: parent, path: '/live', component: LivePage }),
  createRoute({ getParentRoute: parent, path: '/bench', component: BenchPage }),
  createRoute({ getParentRoute: parent, path: '/settings', component: SettingsPage }),
  // the builds live on Provision (firmware); before the general /settings/$section, which would take the path
  moved('/settings/builds', '/provision', undefined, { view: 'firmware' }),
  createRoute({ getParentRoute: parent, path: '/settings/$section', component: SettingsPage }),
  createRoute({ getParentRoute: parent, path: '/ui', component: SpecimenPage }),
  moved('/device/$alias', '/devices/$id', (p) => ({ id: p.alias ?? '' })),
  moved('/ports', '/settings/$section', () => ({ section: 'ports' })),
  moved('/builds', '/provision', undefined, { view: 'firmware' }),
  moved('/network', '/settings/$section', () => ({ section: 'networks' })),
  moved('/agents', '/settings/$section', () => ({ section: 'agents' })),
]);

const routeTree = root.addChildren([inShell, createRoute({ getParentRoute: () => root, path: '/view/$id/$instance', component: ViewPage })]);

export const router = createRouter({ routeTree, history: createHashHistory(), defaultPreload: false });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
