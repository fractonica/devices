// Designs feed-f1, flow-f1, watch-w1 and web-device-w1: the feed ops, then the fifteen of captures, triggers and flows,
// then capture_take and job_finish, then screen_show, then client_cert, then sensor_read and sensor_record, then the six widget ops, then the six of apps on devices came at the end. The registry checkpoints from before hash the ops without them.
export function beforeFeed<T extends { name: string }>(ops: readonly T[]): T[] {
  return ops.filter((o) => !/^(feed|capture|trigger|flow)_|^job_finish$|^screen_show$|^client_cert$|^sensor_|^widget_|^device_app_|^folder_list$/.test(o.name));
}
