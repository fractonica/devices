// The hub's page for a screen. In a browser it is a device of its own (device.ts). In the web view of an app that is a
// device already it only draws, and the app says what (app.ts, spec 13 §13.13): that is when its address names a key.

import { applyHubTheme, setHubIcon } from '@fractonica/dashboard/tokens';

import './page.css';

applyHubTheme();
setHubIcon();

const KEY = 'fractonica.screen-key';
function screenKey(): string | null {
  const given = new URLSearchParams(location.hash.slice(1)).get('screen');
  try {
    if (given) {
      history.replaceState(null, '', location.pathname); // it does not stay in the address
      sessionStorage.setItem(KEY, given);
    }
    return given ?? sessionStorage.getItem(KEY); // the web view was only loaded again
  } catch {
    return given;
  }
}

const key = screenKey();
if (key) {
  void import('./app.ts').then((m) => m.begin(key));
} else {
  void import('./device.ts');
}
