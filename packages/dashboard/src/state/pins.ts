// WIRING-2 (design wiring-w2 D3): a device's pins in words, for its Wiring page, its instrument rows and its
// instrument pages. device_pins answers them (from the build it runs, else its profile); this turns them into the
// short line a row carries, the list by GPIO, the board's header rows with what sits on each, and where they came
// from. Pure: tested in node (test/pins-state.test.ts).

/** One pin as device_pins gives it (the protocol's ManifestPin). */
export interface PinView {
  gpio: number;
  role: string;
  of?: 'store';
  held?: boolean;
  shared?: boolean;
}

/** The parts of device_pins' answer these read. */
export interface PinsView {
  source: 'build' | 'profile' | 'none';
  instances: readonly { name: string; cap: string; bind: string | null; pins: readonly PinView[] }[];
  board_pins: readonly { gpio: number; role: string }[];
  headers: Readonly<Record<string, readonly (number | string)[]>>;
  free: readonly number[];
}

/** A pin's own words: the GPIO, and the driver's word for it when the driver has more than one (ain1, sda, d0). */
export function pinText(p: PinView): string {
  return p.role && p.role !== 'gpio' ? `GPIO ${p.gpio} ${p.role}` : `GPIO ${p.gpio}`;
}

/** What a pin is beside its GPIO: the store's, held at a level, a shared bus line. */
export function pinNote(p: PinView): string | null {
  const words = [p.of === 'store' ? 'its card' : null, p.held ? 'held' : null, p.shared ? 'shared bus' : null].filter(Boolean);
  return words.length ? words.join(', ') : null;
}

/** The most GPIO numbers a row's short line names before it counts them instead. */
export const SHORT_MAX = 5;

/**
 * An instrument's pins in a row's short line: `GPIO 13`, `GPIO 6 · 5 · 10 · 20 · 7` in the driver's order, or
 * `18 GPIOs` past SHORT_MAX. Pins only held at a level are left out; null for none (a radio, a face).
 */
export function pinsShort(pins: readonly PinView[] | undefined): string | null {
  const list = [...new Set((pins ?? []).filter((p) => !p.held).map((p) => p.gpio))];
  if (!list.length) {
    return null;
  }
  return list.length > SHORT_MAX ? `${list.length} GPIOs` : `GPIO ${list.join(' · ')}`;
}

/** The pins of each instance by name. */
export function pinsByInstance(view: PinsView | undefined): Map<string, readonly PinView[]> {
  return new Map((view?.instances ?? []).map((i) => [i.name, i.pins]));
}

/** Who sits on a GPIO: an instance with the driver's word for the pin, or the board itself (its test pin, battery sense). */
export interface PinUser {
  instance: string | null;
  role: string;
  note: string | null;
}

const BOARD_WORDS: Record<string, string> = { test_pin: 'test pin', battery: 'battery sense' };

/** A board pin's words: `test pin`, `battery sense`. */
export function boardPinWord(role: string): string {
  return BOARD_WORDS[role] ?? role.replaceAll('_', ' ');
}

/** Every GPIO in use, lowest first, with who uses it (a shared bus line has several). */
export function byGpio(view: PinsView): { gpio: number; users: PinUser[] }[] {
  const at = new Map<number, PinUser[]>();
  const add = (gpio: number, u: PinUser) => at.set(gpio, [...(at.get(gpio) ?? []), u]);
  for (const i of view.instances) {
    for (const p of i.pins) {
      add(p.gpio, { instance: i.name, role: p.role, note: pinNote(p) });
    }
  }
  for (const b of view.board_pins) {
    add(b.gpio, { instance: null, role: boardPinWord(b.role), note: null });
  }
  return [...at].sort((a, b) => a[0] - b[0]).map(([gpio, users]) => ({ gpio, users }));
}

/** A user's words on a GPIO's row: `matrix`, `motor ain1`, `test pin`. */
export function userText(u: PinUser): string {
  if (u.instance === null) {
    return u.role;
  }
  return u.role && u.role !== 'gpio' ? `${u.instance} ${u.role}` : u.instance;
}

/** One position of a header row: pin 1 first, a GPIO or a power pin's name, and what sits on it. */
export interface HeaderSlot {
  /** 1-based, as the board file counts. */
  pos: number;
  label: string;
  gpio: number | null;
  users: PinUser[];
  /** A GPIO no instance uses that the board lists free. */
  free: boolean;
}

/** The board's header rows (its file's names: left, right, J1, J3) with what sits on each position. */
export function headerSlots(view: PinsView): { name: string; slots: HeaderSlot[] }[] {
  const users = new Map(byGpio(view).map((r) => [r.gpio, r.users]));
  const free = new Set(view.free);
  return Object.entries(view.headers).map(([name, row]) => ({
    name,
    slots: row.map((p, i) => {
      const gpio = typeof p === 'number' ? p : null;
      return { pos: i + 1, label: gpio === null ? String(p) : `GPIO ${gpio}`, gpio, users: gpio === null ? [] : (users.get(gpio) ?? []), free: gpio !== null && free.has(gpio) };
    }),
  }));
}

/** The GPIOs in use that no header position reaches (on the module, a board LED, a camera's FPC). */
export function offHeader(view: PinsView): number[] {
  const reached = new Set(Object.values(view.headers).flatMap((row) => row.filter((p): p is number => typeof p === 'number')));
  return byGpio(view)
    .map((r) => r.gpio)
    .filter((g) => !reached.has(g));
}

/** The line that says where the pins come from. */
export function sourceWords(source: PinsView['source'], profile: string | null): string {
  switch (source) {
    case 'build':
      return 'from the firmware it runs';
    case 'profile':
      return profile ? `from its profile ${profile}, as the checkout has it now` : 'from its profile, as the checkout has it now';
    default:
      return 'not known';
  }
}

/** A guide that is about this device: it names the device, or the profile it runs. */
export function guidesFor<G extends { device: string | null; profile: string | null }>(guides: readonly G[], alias: string, profile: string | null): G[] {
  return guides.filter((g) => g.device === alias || (profile !== null && g.profile === profile));
}
