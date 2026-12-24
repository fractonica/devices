// What a Feed entry says, in words (design flow-f1 D3-D4): one place for the CLI, the dashboard and an app's page. Only
// what the record holds: no time, no length of time, no Fractonica number; those are the page's.

/**
 * The type of an entry, `feed.<type>` as a record kind, is its owner's: it decides how a page draws it. Its medium
 * (`data.medium`) says what it is made of, so a page that knows no such type draws it as its medium.
 */
export const FEED_MEDIA = ['photo', 'timelapse', 'video', 'audio', 'value', 'curve', 'note'] as const;
export type FeedMedium = (typeof FEED_MEDIA)[number];
export const FEED_PREFIX = 'feed.';
/** The sort a person filters by: `journal`, or an entry's type. */
export const feedKind = (type: string): string => (type === 'journal' ? 'journal.*' : `${FEED_PREFIX}${type}`);
/** The type of a record: `journal`, an entry's own, or null for any other kind. */
export const feedType = (kind: string): string | null => (kind.startsWith('journal.') ? 'journal' : kind.startsWith(FEED_PREFIX) ? kind.slice(FEED_PREFIX.length) : null);

type Data = Record<string, unknown>;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The medium of an entry: its own word for it, else `note`. */
export function feedMedium(data: Data): FeedMedium {
  return (FEED_MEDIA as readonly unknown[]).includes(data.medium) ? (data.medium as FeedMedium) : 'note';
}

/** How many units of the catalog make one of the unit people read: 3990 mV is 3.99 V. */
const SCALES: Readonly<Record<string, readonly [per: number, unit: string, places: number]>> = {
  mV: [1000, 'V', 2],
  mg: [1000, 'g', 1],
  'degC/10': [10, '°C', 1],
  'dBFS/10': [10, 'dBFS', 1],
};

/** The unit people read a catalog unit in: V for mV; '' for none. */
export const readingUnit = (unit: unknown): string => SCALES[str(unit)]?.[1] ?? str(unit);

/** A value as people read it, "3.99 V"; without its unit when `bare`. */
export function readingValue(value: unknown, unit: unknown, bare = false): string {
  if (!isNum(value)) {
    return '';
  }
  const [per, name, places] = SCALES[str(unit)] ?? [1, str(unit), 1];
  const v = value / per;
  const text = Number.isInteger(v) && per === 1 ? String(v) : v.toFixed(places);
  return bare || !name ? text : `${text} ${name}`;
}

const EVENT_WORDS: Readonly<Record<string, string>> = {
  boot: 'started',
  click: 'press',
  long_press: 'long press',
  gesture: 'gesture',
  ui: 'touch on the screen',
  settled: 'weight settled',
  charge: 'charger',
  level_change: 'level',
  protect: 'battery protection',
  crossed: 'crossed a level',
  cut: 'supply cut',
  done: 'done',
  fault: 'fault',
  lost_power: 'clock lost power',
  mounted: 'card in',
  unmounted: 'card out',
};

/** An event's name in words. */
export const feedEventWords = (event: string): string => EVENT_WORDS[event] ?? event.replaceAll('_', ' ');

/** What an entry of the Feed holds, in one line without its title, its text or the name of its board; '' for any other record. */
export function feedWords(r: { kind: string; data: Data }): string {
  if (!r.kind.startsWith(FEED_PREFIX)) {
    return '';
  }
  const d = r.data;
  const size = isNum(d.width) && isNum(d.height) ? `, ${d.width}×${d.height}` : '';
  const what = str(d.measures) || (d.member ? `${str(d.instance)}.${str(d.member)}` : '');
  switch (feedMedium(d)) {
    case 'photo':
      return `a photo${size}`;
    case 'timelapse':
      return `a timelapse${isNum(d.frames) ? ` of ${d.frames} pictures` : ''}${size}`;
    case 'video':
      return `a video${size}`;
    case 'audio':
      return 'a recording';
    case 'value':
      return `${what}: ${readingValue(d.value, d.unit)}`;
    case 'curve':
      return `${what}: ${d.min === d.max ? readingValue(d.min, d.unit) : `${readingValue(d.min, d.unit, true)} to ${readingValue(d.max, d.unit)}`}`;
    default:
      return '';
  }
}
