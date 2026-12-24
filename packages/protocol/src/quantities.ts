// What an fr.sensor channel measures (design phone-p1 D2), in the units people read. On the wire a value is a whole
// number of a small unit its quantity fixes (schema/capabilities/sensor.cap.yaml), so none travels without one; above
// the wire (the ops, a recording, a flow, the dashboard) it is `unit` below. One table for all of them.

import type { SensorQuantity } from './gen/caps/sensor.ts';

export interface QuantityDef {
  /** The unit people read; '' for none. */
  unit: string;
  /** How many of the wire's units make one. */
  per: number;
  /** Decimals that keep everything the wire says. */
  places: number;
  /** Decimals worth reading. */
  reads: number;
}

export const QUANTITIES: Readonly<Record<SensorQuantity, QuantityDef>> = {
  number: { unit: '', per: 1, places: 0, reads: 0 },
  acceleration: { unit: 'm/s²', per: 1000, places: 3, reads: 2 },
  turn_rate: { unit: '°/s', per: 1000, places: 3, reads: 1 },
  angle: { unit: '°', per: 1000, places: 3, reads: 1 },
  magnetic_field: { unit: 'µT', per: 1000, places: 3, reads: 1 },
  pressure: { unit: 'hPa', per: 100_000, places: 5, reads: 2 },
  length: { unit: 'm', per: 1000, places: 3, reads: 2 },
  position: { unit: '°', per: 10_000_000, places: 7, reads: 5 },
  speed: { unit: 'm/s', per: 1000, places: 3, reads: 1 },
  illuminance: { unit: 'lx', per: 1000, places: 3, reads: 0 },
  near: { unit: '', per: 1, places: 0, reads: 0 },
  temperature: { unit: '°C', per: 1000, places: 3, reads: 1 },
  humidity: { unit: '%', per: 1000, places: 3, reads: 0 },
};

/** fr.sensor's "no value now". */
export const NO_VALUE = -2147483648;

/** One of an instance's channels, `index` in the order of `values`. */
export interface SensorChannel {
  name: string;
  quantity: SensorQuantity;
  index: number;
}

const isQuantity = (q: unknown): q is SensorQuantity => typeof q === 'string' && Object.hasOwn(QUANTITIES, q);

/** An instance's channels from its properties `names` and `quantities`; null while it has not said both. */
export function sensorChannels(names: unknown, quantities: unknown): SensorChannel[] | null {
  if (typeof names !== 'string' || !names || !Array.isArray(quantities)) {
    return null;
  }
  const list = names.split(' ');
  return list.length === quantities.length ? list.map((name, index) => ({ name, quantity: isQuantity(quantities[index]) ? quantities[index] : 'number', index })) : null;
}

/** A wire value in its quantity's unit, or null when the device cannot say it now. */
export function sensorValue(raw: unknown, quantity: SensorQuantity): number | null {
  const q = QUANTITIES[quantity];
  return typeof raw === 'number' && Number.isFinite(raw) && raw !== NO_VALUE ? Number((raw / q.per).toFixed(q.places)) : null;
}

/**
 * A value as a person reads it, without its unit: `9.81`, `−0.4`, `yes` for something near, `–` for none. A minus is a
 * minus sign, and a nought has none.
 */
export function readingText(value: number | null | undefined, quantity: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '–';
  }
  if (quantity === 'near') {
    return value ? 'yes' : 'no';
  }
  const text = isQuantity(quantity) ? Math.abs(value).toFixed(QUANTITIES[quantity].reads) : String(Math.abs(value));
  return value < 0 && Number(text) !== 0 ? `−${text}` : text;
}

/** What a channel is in words: `air pressure`, `compass heading`; one that has its instance's name is that name. */
export const channelWords = (instance: string, channel: string): string => (instance === channel ? channel : `${instance} ${channel}`).replaceAll('_', ' ');
