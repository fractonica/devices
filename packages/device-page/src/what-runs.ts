// What this browser runs on, in the few words a person would call it: the first name of the device, and the line the
// hub's list of clients shows. Browsers say little that is certain, so nothing depends on it but these words.

export interface WhatRuns {
  /** `iPad`, `Mac`. */
  name: string;
  /** `Safari on iPad`. */
  platform: string;
  /** Its system stops a page that is not looked at. */
  sleeps: boolean;
  /** An iPhone or an iPad: a certificate is installed there, whichever browser it is. */
  ios: boolean;
}

export function whatRuns(ua: string, touchPoints: number): WhatRuns {
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1); // an iPad says it is a Mac
  const name = ipad
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /CrOS/.test(ua)
        ? 'Chromebook'
        : /Android/.test(ua)
          ? /Mobile/.test(ua)
            ? 'Android phone'
            : 'Android tablet'
          : /Macintosh/.test(ua)
            ? 'Mac'
            : /Windows/.test(ua)
              ? 'Windows PC'
              : /Linux|X11/.test(ua)
                ? 'Linux PC'
                : 'Browser';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser';
  return { name, platform: `${browser} on ${name}`, sleeps: ipad || /iPhone|Android/.test(ua), ios: ipad || /iPhone/.test(ua) };
}

/**
 * By what name the hub's secure page is opened. The certificate is for the hub's name and for the address it had when it
 * was made. An Apple device finds the name by itself, wherever the hub's address goes; other devices may not, so they
 * keep the one they came by.
 */
export function secureHost(here: string, names: readonly string[], what: Pick<WhatRuns, 'ios' | 'name'>): string {
  const name = names.find((n) => n.endsWith('.local'));
  return name && (what.ios || (what.name === 'Mac' && !names.includes(here))) ? name : here;
}
