// A view's window (design phone-p1 D9): its address, and the size and place it had last, kept in this browser for each
// instrument. Pure and tested in node (test/view-window.test.ts); views/open.ts opens it, pages/view.tsx keeps it.

export interface Place {
  /** The window's inner size and its place on the screen, CSS px. */
  width: number;
  height: number;
  left: number;
  top: number;
}

export const PLACES_KEY = 'fractonica.view.places';
/** Instruments whose place is kept: the ones opened last. */
export const PLACES_MAX = 64;
export const LEAST: Pick<Place, 'width' | 'height'> = { width: 260, height: 180 };

/** The first size of an instrument's window, by what it shows. */
export function firstSize(cap: string | undefined): Pick<Place, 'width' | 'height'> {
  switch (cap) {
    case 'fr.camera':
      return { width: 720, height: 500 };
    case 'fr.audio_in':
      return { width: 460, height: 240 };
    case 'fr.sensor':
      return { width: 480, height: 500 };
    default:
      return { width: 460, height: 520 };
  }
}

export function viewPath(device: string, instance: string): string {
  return `/view/${encodeURIComponent(device)}/${encodeURIComponent(instance)}`;
}

/** One window for each instrument: opening it again brings that one forward. */
export const windowName = (deviceId: string, instance: string): string => `fractonica-view-${deviceId}-${instance}`;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPlace = (p: unknown): p is Place => typeof p === 'object' && p !== null && num((p as Place).width) && num((p as Place).height) && num((p as Place).left) && num((p as Place).top);

type Places = [key: string, place: Place][];

function read(text: string | null): Places {
  try {
    const v = JSON.parse(text ?? '[]') as unknown;
    return Array.isArray(v) ? (v as Places).filter((e) => Array.isArray(e) && typeof e[0] === 'string' && isPlace(e[1])) : [];
  } catch {
    return [];
  }
}

export function placeOf(text: string | null, deviceId: string, instance: string): Place | null {
  return read(text).find(([k]) => k === `${deviceId}/${instance}`)?.[1] ?? null;
}

/** The stored text with this instrument's place, the newest last. */
export function withPlace(text: string | null, deviceId: string, instance: string, p: Place): string {
  const key = `${deviceId}/${instance}`;
  const round: Place = { width: Math.round(p.width), height: Math.round(p.height), left: Math.round(p.left), top: Math.round(p.top) };
  return JSON.stringify([...read(text).filter(([k]) => k !== key), [key, round]].slice(-PLACES_MAX));
}

/** window.open's features: the place it had (the browser itself moves one that would be off the screens), else the first size. */
export function windowFeatures(place: Place | null, cap: string | undefined): string {
  const size = place ?? firstSize(cap);
  const parts = ['popup', `width=${Math.max(LEAST.width, size.width)}`, `height=${Math.max(LEAST.height, size.height)}`];
  if (place) {
    parts.push(`left=${place.left}`, `top=${place.top}`);
  }
  return parts.join(',');
}
