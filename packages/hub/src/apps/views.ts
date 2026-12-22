// view_open (packages/protocol/src/ops/views.ts; design phone-p1 D9-D11): names the pages that show a device's
// instruments, and tells the walls open in this hub's dashboard to show them (a live `view.open` event, never stored,
// never sent to another hub: a wall belongs to the dashboard it is open in).

import { FrError, type View, type ViewOpen, type ViewOpName, viewPath } from '@fractonica/protocol';

import { CAMERA_CAP } from '../camera/ops.ts';
import type { Handler, HubContext, OpInput } from '../context.ts';
import { resolveOne } from '../registry/hub.ts';
import { nowUs } from '../ring.ts';
import { boardInstances } from './directory.ts';

export const VIEW_HANDLERS: Record<ViewOpName, Handler> = {
  view_open: (input: OpInput<'view_open'>, hub: HubContext): ViewOpen => {
    const dev = resolveOne(hub, input.device);
    const all = boardInstances(hub, dev);
    if (!all) {
      throw new FrError('NOT_FOUND', `${dev.alias} has not told this hub what instruments it has yet: nothing is known of its firmware`);
    }
    const has = all.map((c) => `${c.name} (${c.cap})`).join(', ') || 'none';
    const names = [...new Set(input.instances ?? all.filter((c) => c.cap === CAMERA_CAP).map((c) => c.name))];
    if (!names.length) {
      throw new FrError('INVALID_ARGS', `${dev.alias} has no camera: name what to show (it has ${has})`);
    }
    const origin = hub.staticSite.dashboard().url.replace(/\/+$/, '');
    const views = names.map((name): View => {
      const inst = all.find((c) => c.name === name);
      if (!inst) {
        throw new FrError('NOT_FOUND', `${dev.alias} has no instance ${name} (it has ${has})`);
      }
      return { device: dev.device_id, alias: dev.alias, instance: inst.name, cap: inst.cap, url: `${origin}${viewPath(dev.alias, inst.name)}` };
    });
    let walls = 0;
    if (input.wall) {
      walls = hub.wsServer?.listeners?.('view.open') ?? 0;
      hub.events.publish(
        { type: 'view.open', device: dev.device_id, alias: dev.alias, t_hub_us: nowUs(), fields: { views: views.map((v) => ({ device: v.device, alias: v.alias, instance: v.instance, cap: v.cap })) } },
        { durable: false },
      );
    }
    return { views, walls };
  },
};
