// The places to fill in, in a title, a text or a command's argument (design flow-f1 D3, D5): `{value}`, `{device}`, and
// `{block.field}` for what an earlier block of a flow gave. An argument that is one place and nothing else keeps its
// type, so `{"count": "{press.hold_ms}"}` sends a number.

const PLACE = /\{([a-z0-9][a-z0-9_-]*(?:\.[A-Za-z0-9_]+)*)\}/g;
const ONE_PLACE = /^\{([a-z0-9][a-z0-9_-]*(?:\.[A-Za-z0-9_]+)*)\}$/;

export type Values = Readonly<Record<string, unknown>>;

/** The places of a text. */
export const placesOf = (text: string): string[] => [...text.matchAll(PLACE)].map((m) => m[1]);

function look(values: Values, path: string): unknown {
  let v: unknown = values;
  for (const part of path.split('.')) {
    if (typeof v !== 'object' || v === null || !Object.hasOwn(v, part)) {
      return undefined;
    }
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

const said = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** A text with its places filled in; one that nothing gave a value to is left empty. */
export const fillText = (text: string, values: Values): string => text.replace(PLACE, (_all, path: string) => said(look(values, path)));

/** A JSON value with the places of its texts filled in. */
export function fillValue(v: unknown, values: Values): unknown {
  if (typeof v === 'string') {
    const only = ONE_PLACE.exec(v);
    return only ? (look(values, only[1]) ?? null) : fillText(v, values);
  }
  if (Array.isArray(v)) {
    return v.map((x) => fillValue(x, values));
  }
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillValue(x, values)]));
  }
  return v;
}

/** The texts inside a JSON value. */
export function textsOf(v: unknown): string[] {
  return typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(textsOf) : typeof v === 'object' && v !== null ? Object.values(v).flatMap(textsOf) : [];
}
