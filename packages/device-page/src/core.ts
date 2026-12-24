// The temporal core on the page: the same vendored fractonica.wasm the dashboard, the hub and the CLI use.
import { type Core, loadCoreFrom } from '@fractonica/time/browser';

import wasmUrl from '../../time/vendor/fractonica.wasm?url';

let loading: Promise<Core> | null = null;
export function theCore(): Promise<Core> {
  loading ??= loadCoreFrom(wasmUrl).catch((e: unknown) => {
    loading = null;
    console.error('the temporal core did not load:', e);
    throw e;
  });
  return loading;
}
