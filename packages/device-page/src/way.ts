// The ways to the hub's secure side (design https-h1 D1): the hub says at `GET /v1` what its certificate is good for, and
// which of those addresses this device trusts only trying them tells. A browser that does not trust one fails at once
// and says no more than that; so a page asks quietly, and goes where it is answered.

import type { WhatRuns } from './what-runs.ts';

/** What `GET /v1` says of the hub's https: the port, the names and addresses its certificate is for, its root's SHA-256. */
export interface Https {
  port: number;
  names: string[];
  fingerprint?: string;
}
export interface HubInfo {
  https: Https | null;
  /** Which hub it is, so that an address that is another one's now is not taken for it. */
  id: string;
}

/** Longer than this no page waits to learn where it should be. */
const ALL_MS = 1500;
/** One answered: a better one gets this much longer. */
const BETTER_MS = 400;

export async function hubInfo(base = '', signal?: AbortSignal): Promise<HubInfo> {
  const r = await fetch(`${base}/v1`, { cache: 'no-store', ...(signal ? { signal } : {}) });
  const v = (await r.json()) as { https?: Https | null; network?: { hub?: string } };
  return { https: v.https ?? null, id: v.network?.hub ?? '' };
}

/**
 * The hub's secure addresses, best first: where this device was before; the hub's name for one that finds it by name,
 * since that stays when the hub's address changes; the address it came by; the rest.
 */
export function secureAddresses(here: string, https: Https, what: Pick<WhatRuns, 'ios' | 'name'>, before?: string): string[] {
  const origin = (host: string) => `https://${host}:${https.port}`;
  const known = https.names.map(origin);
  const byName = https.names.filter((n) => n.endsWith('.local')).map(origin);
  const apple = what.ios || what.name === 'Mac';
  return [...new Set([...(before && known.includes(before) ? [before] : []), ...(apple ? byName : []), ...(https.names.includes(here) ? [origin(here)] : []), ...known])];
}

/** The best of these addresses that this device trusts and that is this hub; null when there is none, or none in time. */
export function trusted(addresses: readonly string[], id: string, ask: (base: string, signal: AbortSignal) => Promise<HubInfo> = hubInfo): Promise<string | null> {
  return new Promise((done) => {
    const stop = new AbortController();
    const waiting = new Set(addresses);
    const good = new Set<string>();
    let better: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(all);
      clearTimeout(better);
      done(addresses.find((a) => good.has(a)) ?? null);
      stop.abort();
    };
    const all = setTimeout(finish, ALL_MS);
    const look = () => {
      const best = addresses.findIndex((a) => good.has(a));
      if (!waiting.size || (best >= 0 && !addresses.slice(0, best).some((a) => waiting.has(a)))) {
        finish();
      } else if (best >= 0) {
        better ??= setTimeout(finish, BETTER_MS);
      }
    };
    for (const a of addresses) {
      ask(a, stop.signal)
        .then((v) => v.id === id && good.add(a))
        .catch(() => undefined)
        .finally(() => {
          waiting.delete(a);
          look();
        });
    }
    look();
  });
}
