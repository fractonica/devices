// How a device comes to trust the hub's certificate, for each kind of it (design https-h1 D2): once done, its browsers
// open the secure page without a warning. The words name what the system's own windows say, so a person finds them.

import { caps, el } from './dom.ts';
import type { WhatRuns } from './what-runs.ts';

const step = (...c: (HTMLElement | string)[]) => el('li', {}, ...c);
const words = (s: string) => el('span', {}, s);
const get = () => el('a', { class: 'plate quiet', href: '/device/hub.crt' }, caps('Get the certificate'));

/** The steps; `last` is what comes when they are done. */
export function installSteps(runs: Pick<WhatRuns, 'ios' | 'name'>, last: HTMLElement): HTMLElement {
  const done = step(words('Come back here.'), last);
  if (runs.ios) {
    return el(
      'ol',
      {},
      step(words('In Safari, get it, and allow the download.'), get()),
      step('Settings › Profile Downloaded › Install.'),
      step('Settings › General › About › Certificate Trust Settings: switch on Fractonica hub.'),
      done,
    );
  }
  if (runs.name === 'Mac') {
    return el(
      'ol',
      {},
      step(words('Get it, and open it. Keychain Access asks where to: login.'), get()),
      step('There, open Fractonica hub › Trust, and choose Always Trust.'),
      step('Close that window. The Mac asks for your password.'),
      done,
    );
  }
  if (runs.name === 'Windows PC') {
    return el(
      'ol',
      {},
      step(words('Get it, and open it.'), get()),
      step('Install Certificate › Current User › Place all certificates in the following store › Browse › Trusted Root Certification Authorities.'),
      step('Finish, and Yes.'),
      done,
    );
  }
  if (runs.name.startsWith('Android')) {
    return el(
      'ol',
      {},
      step(words('Get it.'), get()),
      step('In Settings, search for “CA certificate”. Install anyway, and choose hub.crt.'),
      step('Android may say now and then that the network can be monitored: it says so of every certificate a person installs.'),
      done,
    );
  }
  return el('ol', {}, step(words('Get it.'), get()), step('In the browser’s settings, search for “certificates”. Import it under Authorities, for websites.'), done);
}

/** What to compare, where a system shows it; and the shorter way on the hub's own Mac. */
export function fingerprint(runs: Pick<WhatRuns, 'name'>, sha256: string | undefined): HTMLElement[] {
  return [
    ...(runs.name === 'Mac' ? [el('p', { class: 'fine' }, 'On the hub’s own Mac, “fr records cert --trust” does all of it.')] : []),
    ...(sha256 ? [el('p', { class: 'fine' }, 'Its SHA-256, as “fr records cert” says it on the hub’s computer: ', el('span', { class: 'hex' }, sha256))] : []),
  ];
}
