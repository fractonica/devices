// widget_* (packages/protocol/src/ops/widget.ts, design screen-s1 D5).

import { FrError, type WidgetOpName, widgetOver, type WidgetView } from '@fractonica/protocol';

import type { Handler, HubContext, OpInput } from '../context.ts';
import { requestSignal } from '../prompts.ts';
import { resolveOne } from '../registry/hub.ts';
import { pageScreen } from '../screens/index.ts';
import { widgetsOf } from './index.ts';

/** Waits until `done`, the time is over, or who asked goes away; answers how it stands. */
async function wait(hub: HubContext, id: string, seconds: number, done: () => boolean): Promise<WidgetView> {
  const all = widgetsOf(hub);
  const signal = requestSignal.getStore();
  if (seconds > 0 && !done() && !signal?.aborted) {
    await new Promise<void>((resolve) => {
      const end = () => {
        clearTimeout(timer);
        all.events.off('change', on);
        signal?.removeEventListener('abort', end);
        resolve();
      };
      const on = (which: string) => {
        if (which === id && (!all.has(id) || done())) {
          end();
        }
      };
      const timer = setTimeout(end, seconds * 1000);
      all.events.on('change', on);
      signal?.addEventListener('abort', end);
    });
  }
  return all.view(all.need(id));
}

export const WIDGET_HANDLERS: Record<WidgetOpName, Handler> = {
  widget_show: async (i: OpInput<'widget_show'>, hub) => {
    const dev = resolveOne(hub, i.device);
    const inst = pageScreen(hub, dev, i.instance);
    const all = widgetsOf(hub);
    const w = await all.make(dev, inst.name, i.widget, { ...(i.for_s !== undefined ? { for_s: i.for_s } : {}), feed: i.feed });
    return wait(hub, w.widget_id, i.wait_s, () => widgetOver(all.need(w.widget_id).state));
  },
  widget_wait: async (i: OpInput<'widget_wait'>, hub) => {
    const all = widgetsOf(hub);
    all.need(i.widget_id);
    return wait(hub, i.widget_id, i.wait_s, () => {
      const w = all.need(i.widget_id);
      return widgetOver(w.state) || (i.said !== undefined && (w.said_count ?? 0) > i.said);
    });
  },
  widget_get: (i: OpInput<'widget_get'>, hub) => {
    const all = widgetsOf(hub);
    return all.view(all.need(i.widget_id), { spec: i.spec });
  },
  widget_list: (i: OpInput<'widget_list'>, hub) => {
    const all = widgetsOf(hub);
    const device = i.device !== undefined ? resolveOne(hub, i.device).device_id : null;
    const rows = all.list().filter((w) => (device === null || w.device === device) && (i.state === undefined || (i.state === 'open' ? !widgetOver(w.state) : w.state === i.state)));
    return { widgets: rows.slice(0, i.limit).map((w) => all.view(w, { answers: false })) };
  },
  widget_end: async (i: OpInput<'widget_end'>, hub) => {
    const all = widgetsOf(hub);
    return all.view(await all.end(i.widget_id));
  },
  widget_remove: async (i: OpInput<'widget_remove'>, hub) => {
    if (!(await widgetsOf(hub).remove(i.widget_id))) {
      throw new FrError('NOT_FOUND', `no widget ${i.widget_id}`);
    }
    return { widget_id: i.widget_id, removed: true };
  },
};
