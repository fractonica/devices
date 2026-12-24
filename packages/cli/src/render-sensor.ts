// Human rendering of the sensor ops (design phone-p1 D2): `fr sensor read` as a line a channel, `fr sensor record` (a
// sensor job) as one summary line and each channel's range after the job's head. render.ts dispatches here.

import { readingText } from '@fractonica/protocol';

type Row = Record<string, unknown>;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const who = (r: Row) => `${String(r.alias ?? r.device)} ${String(r.instance)}`;

/** A channel's number as a person reads it, with its unit: `9.81 m/s²`, `312.4°`, `yes`; `-` for none. */
export function formatReading(c: Row, v: unknown): string {
  if (!isNum(v)) {
    return '-';
  }
  const unit = String(c.unit ?? '');
  const text = readingText(v, String(c.quantity)).replace('−', '-'); // a terminal's text is copied
  return unit ? `${text}${unit.startsWith('°') && unit !== '°C' ? '' : ' '}${unit}` : text;
}

const width = (rows: Row[]) => Math.max(0, ...rows.map((c) => String(c.name).length));

/** sensor_read: a line a channel. */
export function renderSensorRead(r: Row): string {
  const channels = (r.channels as Row[] | undefined) ?? [];
  const w = width(channels);
  const age = isNum(r.age_ms) && r.age_ms >= 1000 ? `, ${(r.age_ms / 1000).toFixed(1)} s ago` : '';
  return [`${who(r)}${age}`, ...channels.map((c) => `  ${String(c.name).padEnd(w)}  ${formatReading(c, c.value)}`)].join('\n');
}

/** sensor_record's result: a summary line, then each channel's range. */
export function renderSensorRecord(r: Row): string {
  const channels = (r.channels as Row[] | undefined) ?? [];
  const w = width(channels);
  const told = channels.filter((c) => isNum(c.min) || isNum(c.max));
  return [
    `${who(r)}: ${String(r.samples)} samples in ${String(r.seconds)} s, ${isNum(r.rate_hz) ? r.rate_hz.toFixed(1) : '-'} a second${isNum(r.dropped) && r.dropped ? `, ${r.dropped} lost` : ''}, ${String(r.reason)}${r.path ? `; file ${String(r.path)}` : ''}`,
    ...told.map((c) => `  ${String(c.name).padEnd(w)}  ${formatReading(c, c.min)} to ${formatReading(c, c.max)}${isNum(c.mean) && c.quantity !== 'near' ? `, mean ${formatReading(c, c.mean)}` : ''}`),
  ].join('\n');
}
