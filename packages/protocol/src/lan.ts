// What a client of the client port may ask a board (design unify-u1-stage3 D3; spec 13 §13.9). An op's `lan`
// (ops/common.ts) says who may call it; `command_send`, `binding_set` and the app socket's `cmd` then carry any command
// of the catalog, so the commands have a table of their own, or a client without `admin` could do through them what it
// may not do through the op made for it (fr.storage remove for storage_rm). The rule is the same: a command nobody
// listed is closed, so one added to the catalog stays closed until someone opens it (test/protocol-lan.test.ts holds
// the whole catalog).

import type { OpLan } from './ops/common.ts';

const words = (text: string): readonly string[] => text.split(/\s+/).filter(Boolean);

/**
 * The commands a client may send, by capability and by the scope it needs. `devices`: what a board does and undoes
 * (outputs, motion, readings, settings another call sets back). `admin`: what cannot be put back, or draws on a cell.
 * In neither, so closed on the LAN: what the hub itself tells a node (fr.node `net_set`, `set_alias`, `bind_set`,
 * `hubs_set`, …: ops do those), `reboot`, fr.diag, fr.radio_tx, the commands whose stream or play id only the hub can
 * issue (`stream_start`, fr.audio_out `play`, `sd_fetch`), and the test-only ones of a debug build.
 */
export const LAN_COMMANDS: Readonly<Record<string, Readonly<Partial<Record<OpLan, readonly string[]>>>>> = {
  'fr.led': { devices: words('set toggle blink stop') },
  'fr.display': { devices: words('clear text fill_rect set_brightness ui_load ui_set bitmap refresh hold show') },
  'fr.audio_out': { devices: words('tone stop set_volume') },
  'fr.analog_in': { devices: words('read') },
  'fr.audio_in': { devices: words('level_get monitor_start monitor_stop') },
  'fr.csi': { devices: words('baseline_reset') },
  'fr.camera': { devices: words('set sd_list'), admin: words('sd_delete') },
  'fr.scale': { devices: words('tare calibrate read watch_start watch_stop'), admin: words('reset_calibration') },
  'fr.battery': { devices: words('read calibrate'), admin: words('reset_calibration load gate') },
  'fr.haptic': { devices: words('pulse play stop tap') },
  'fr.storage': { devices: words('info list stat read'), admin: words('write remove mkdir rename remount') },
  'fr.rtc': { devices: words('read set'), admin: words('set_aging') },
  'fr.stepper': { devices: words('move_to move_by jog stop halt hold release zero configure'), admin: words('reset_settings') },
  'fr.buzzer': { devices: words('tone beep melody stop set_volume') },
  'fr.face': { devices: words('show input set') },
  'fr.pixels': { devices: words('configure set fill pixels bitmap play stop') },
  'fr.node': { devices: words('identify describe get_state bind_list hubs_get') },
};

const RANK: Readonly<Record<OpLan, number>> = { devices: 0, admin: 1 };

function inCap(cap: string, command: string): OpLan | null {
  const c = LAN_COMMANDS[cap];
  return c?.devices?.includes(command) ? 'devices' : c?.admin?.includes(command) ? 'admin' : null;
}

/**
 * The scope a client needs to send `command` to an instance of `cap`; null: no client on the LAN sends it. With the
 * capability not known (`cap` null: a board whose firmware this hub has never seen), the strictest answer over the
 * capabilities of `catalog` that have a command of that name.
 */
export function lanCommand(cap: string | null, command: string, catalog: readonly { name: string; commands: readonly { name: string }[] }[]): OpLan | null {
  if (cap !== null) {
    return inCap(cap, command);
  }
  let strictest: OpLan | null = null;
  for (const c of catalog) {
    if (c.commands.some((x) => x.name === command)) {
      const need = inCap(c.name, command);
      if (need === null) {
        return null;
      }
      strictest = strictest === null || RANK[need] > RANK[strictest] ? need : strictest;
    }
  }
  return strictest;
}

/**
 * The commands a client with `devices` may send, by capability, with those that need `admin` too when it has that: what
 * the welcome of `/v1/app` tells it (`may.commands`), and lanCommand()'s answers turned round. A capability with nothing
 * open is not in it.
 */
export function lanCommands(admin: boolean): Record<string, string[]> {
  const open = Object.entries(LAN_COMMANDS).map(([cap, c]): [string, string[]] => [cap, [...(c.devices ?? []), ...(admin ? (c.admin ?? []) : [])]]);
  return Object.fromEntries(open.filter(([, commands]) => commands.length > 0));
}

/** Whether a client may send MSG `topic`: not one of the hub's own (`fr.adopt` gives a node its identity). */
export function lanTopic(topic: string): boolean {
  return !topic.trim().toLowerCase().startsWith('fr.');
}
