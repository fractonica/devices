// Pairing (design watch-w1 "The PAIR button"): what the PAIR panel works out from the hub's answers. The code itself is
// the hub's (`pairing_make`): it is shown once, kept nowhere and never put in a link of this page.

import type { ClientView, QrCode } from '@fractonica/protocol/client';

/** Seconds a code made here lasts: long enough to fetch the phone. */
export const PAIR_TTL_S = 600;

/** The dark modules as one path in module units, a run of a row to a rectangle: a hairline never shows between two. */
export function qrPath(code: QrCode): string {
  let d = '';
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (!code.dark(x, y)) {
        continue;
      }
      const from = x;
      while (code.dark(x + 1, y)) {
        x += 1;
      }
      d += `M${from} ${y}h${x + 1 - from}v1h-${x + 1 - from}z`;
    }
  }
  return d;
}

/**
 * Who took the code: the client that paired since it was made, by the hub's own clock (`expires` less its lifetime), or
 * null. A device that pairs again keeps its id and `created`, so `paired` tells, not a new row.
 */
export function pairedSince(clients: readonly ClientView[], expires: number, ttlS = PAIR_TTL_S): ClientView | null {
  const made = expires - ttlS;
  return clients.filter((c) => !c.revoked && (c.paired ?? 0) >= made).sort((a, b) => b.paired! - a.paired!)[0] ?? null;
}

/** What joins: the app, which is an owner's own and may do everything here, or a browser, which is a device only. */
export type PairWhat = 'app' | 'browser';

/** The browser's address with the name typed beside it: it goes to the page alone, after the `#`. */
export function pageLink(page: string, name: string): string {
  const said = name.trim().slice(0, 60);
  return said ? `${page.replace(/&name=[^&]*/, '')}&name=${encodeURIComponent(said)}` : page;
}
