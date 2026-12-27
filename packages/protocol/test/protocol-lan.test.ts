// Who on the LAN may call what (design unify-u1-stage3 D3, spec 13 §13.9): the whole registry by its `lan`, and the
// whole catalog by the scope a client needs for a command. A new op or command is in neither open list, so it is closed
// on the client port; opening one means writing it into a list here, on purpose.
import { describe, expect, it } from 'vitest';

import { CATALOG } from '../src/gen/index.ts';
import { LAN_COMMANDS, lanCommand, lanCommands, lanTopic, OP_LAN, type OpDef, OPS, REGISTRY_HASH, registryHashOf } from '../src/index.ts';

const ops = OPS as unknown as readonly OpDef[];
const names = (pick: (o: OpDef) => boolean) => ops.filter(pick).map((o) => o.name).sort();
const words = (text: string) => text.split(/\s+/).filter(Boolean).sort();

const DEVICES = words(`
  audio_level audio_monitor battery_calibrate battery_status binding_list binding_set camera_sd_list camera_set camera_status capability_list
  capture_list capture_run capture_take
  cell_list cell_show command_send csi_status device_app_close device_app_launch device_app_shutdown device_get device_hubs_get device_list device_pins device_update display_refresh display_text
  events_read haptic_play haptic_pulse haptic_stop haptic_tap hub_peers job_cancel job_finish job_get job_logs job_wait latency_stats logs_assert logs_read
  message_send ota_status rtc_read rtc_set rtc_sync scale_calibrate scale_read scale_status scale_tare storage_info storage_ls
  time_convert time_ladder time_next time_now trigger_fire wait_for_device wait_for_event wait_for_log`);
const ADMIN = words(`
  app_list app_logs app_logs_wait app_remove app_restart app_start app_stop battery_load battery_reset_calibration binding_clear camera_sd_delete
  device_adopt device_hubs_set ota_deploy rtc_aging scale_reset_calibration storage_mkdir storage_rm`);

describe('who on the LAN may call an op (lan)', () => {
  it('the registry by lan; everything else is this machine\'s own', () => {
    expect(OP_LAN).toEqual(['devices', 'admin']);
    expect(names((o) => o.lan === 'devices')).toEqual(DEVICES);
    expect(names((o) => o.lan === 'admin')).toEqual(ADMIN);
    expect(names((o) => o.lan === undefined)).toHaveLength(ops.length - DEVICES.length - ADMIN.length);
  });

  it('no open op names a file or folder of the hub\'s machine, handles its USB ports, takes a secret, or acts on records or clients', () => {
    const open = ops.filter((o) => o.lan !== undefined);
    for (const o of open) {
      expect(o.files, o.name).toBeUndefined();
      expect(o.target, o.name).not.toBe('port');
      expect(o.name, o.name).not.toMatch(/^(record|client|pairing|network|port|serial|flash|build|test)_/);
      // `path` is a path on a board's card, `from` an end of a binding or a microphone.
      const fields = Object.keys(o.input.shape);
      for (const f of ['source_dir', 'out', 'file', 'script', 'password', 'token', 'set']) {
        expect(fields, o.name).not.toContain(f);
      }
      for (const [f, schema] of Object.entries(o.input.shape as Record<string, { description?: string }>)) {
        const says = (schema.description ?? '').replace(/^a path on the card: absolute/, 'a path on the card');
        expect(says, `${o.name}.${f}`).not.toMatch(/absolute|FR_HOME|on the Mac|checkout/i);
      }
      expect(o.mcp?.hide, o.name).toBeUndefined();
    }
    // The ones that would read the hub's disk or answer a token, by name: closed whatever else changes.
    for (const name of words('audio_play storage_put screen_show display_image display_render display_html record_import client_generate app_dev_env app_env app_upload app_deploy hub_status hub_doctor device_enroll')) {
      expect(ops.find((o) => o.name === name)!.lan, name).toBeUndefined();
    }
  });

  it('a destructive op needs admin, and lan is not part of REGISTRY_HASH', () => {
    for (const o of ops.filter((x) => x.lan === 'devices')) {
      expect(o.destructive, o.name).not.toBe(true);
    }
    expect(registryHashOf(ops.map((o) => ({ ...o, lan: undefined })))).toBe(REGISTRY_HASH);
  });
});

describe('which commands a client may send', () => {
  const caps = CATALOG.capabilities;

  it('the catalog by the scope a command needs', () => {
    const by = (want: 'admin' | null) => caps.flatMap((c) => c.commands.filter((x) => lanCommand(c.name, x.name, caps) === want).map((x) => `${c.name.slice(3)}.${x.name}`)).sort();
    expect(by('admin')).toEqual(
      words(`battery.gate battery.load battery.reset_calibration camera.sd_delete rtc.set_aging scale.reset_calibration stepper.reset_settings
        storage.mkdir storage.remount storage.remove storage.rename storage.write`),
    );
    // A command added to the catalog lands here until someone opens it.
    expect(by(null)).toEqual(
      words(`analog_in.inject audio_in.stream_start audio_in.stream_stop audio_out.play battery.inject button.inject camera.sd_fetch camera.stream_start
        camera.stream_stop csi.stream_start csi.stream_stop diag.exec display.snapshot display.snapshot_read keys.inject node.bind_clear node.bind_set node.hubs_set
        node.net_set node.reboot node.set_alias node.set_groups radio_tx.start radio_tx.stop rtc.inject scale.inject sensor.read sensor.stream_start
        sensor.stream_stop stepper.inject_fault touch.inject`), // sensor.read: a phone's place is not a client's to ask for
    );
  });

  it('no test-only command and none with an id only the hub can issue is open; every listed name is in the catalog', () => {
    for (const c of caps) {
      for (const x of c.commands) {
        if (x.visibility === 'test' || (x.fields ?? []).some((f) => /issued by the hub/.test(f.doc ?? ''))) {
          expect(lanCommand(c.name, x.name, caps), `${c.name}.${x.name}`).toBeNull();
        }
      }
    }
    for (const [cap, lists] of Object.entries(LAN_COMMANDS)) {
      const known = caps.find((c) => c.name === cap)!.commands.map((x) => x.name);
      const listed = [...(lists.devices ?? []), ...(lists.admin ?? [])];
      expect(listed.filter((n) => !known.includes(n)), cap).toEqual([]);
      expect(new Set(listed).size, cap).toBe(listed.length);
    }
  });

  it('what a client is told it may send is what lanCommand lets through', () => {
    for (const admin of [false, true]) {
      const told = lanCommands(admin);
      for (const c of caps) {
        const may = c.commands.map((x) => x.name).filter((n) => ['devices', ...(admin ? ['admin'] : [])].includes(lanCommand(c.name, n, caps) ?? ''));
        expect([...(told[c.name] ?? [])].sort(), c.name).toEqual(may.sort());
      }
      expect(Object.keys(told).filter((n) => !caps.some((c) => c.name === n))).toEqual([]);
    }
    expect(lanCommands(false)['fr.diag']).toBeUndefined(); // nothing open: not there
  });

  it('a capability this hub does not know: the strictest answer over the ones with such a command', () => {
    expect(lanCommand(null, 'toggle', caps)).toBe('devices');
    expect(lanCommand(null, 'read', caps)).toBeNull(); // open on fr.scale, closed on fr.sensor
    expect(lanCommand(null, 'tare', caps)).toBe('devices');
    expect(lanCommand(null, 'remove', caps)).toBe('admin');
    expect(lanCommand(null, 'play', caps)).toBeNull(); // fr.haptic's is open, fr.audio_out's is not
    expect(lanCommand(null, 'stop', caps)).toBeNull(); // fr.radio_tx
    expect(lanCommand(null, 'no_such_command', caps)).toBeNull();
    expect(lanCommand('fr.nothing', 'set', caps)).toBeNull();
  });

  it('an op and the command it sends need the same scope', () => {
    const pairs: [string, string, string][] = [
      ['storage_rm', 'fr.storage', 'remove'], ['storage_mkdir', 'fr.storage', 'mkdir'], ['storage_ls', 'fr.storage', 'list'], ['storage_info', 'fr.storage', 'info'],
      ['camera_sd_delete', 'fr.camera', 'sd_delete'], ['camera_sd_list', 'fr.camera', 'sd_list'], ['camera_set', 'fr.camera', 'set'],
      ['scale_reset_calibration', 'fr.scale', 'reset_calibration'], ['scale_tare', 'fr.scale', 'tare'], ['scale_calibrate', 'fr.scale', 'calibrate'], ['scale_read', 'fr.scale', 'read'],
      ['battery_reset_calibration', 'fr.battery', 'reset_calibration'], ['battery_load', 'fr.battery', 'load'], ['battery_calibrate', 'fr.battery', 'calibrate'],
      ['rtc_aging', 'fr.rtc', 'set_aging'], ['rtc_set', 'fr.rtc', 'set'], ['rtc_read', 'fr.rtc', 'read'],
      ['haptic_pulse', 'fr.haptic', 'pulse'], ['haptic_play', 'fr.haptic', 'play'], ['haptic_stop', 'fr.haptic', 'stop'], ['haptic_tap', 'fr.haptic', 'tap'],
      ['audio_monitor', 'fr.audio_in', 'monitor_start'], ['audio_level', 'fr.audio_in', 'level_get'], ['display_refresh', 'fr.display', 'refresh'], ['display_text', 'fr.display', 'text'],
      ['device_hubs_get', 'fr.node', 'hubs_get'],
    ];
    for (const [name, cap, command] of pairs) {
      expect(lanCommand(cap, command, caps), `${name} / ${cap} ${command}`).toBe(ops.find((o) => o.name === name)!.lan);
    }
  });

  it('the hub\'s own MSG topics are closed', () => {
    expect(lanTopic('quiz.buzz')).toBe(true);
    expect(lanTopic('fr.adopt')).toBe(false);
    expect(lanTopic(' FR.adopt')).toBe(false);
  });
});
