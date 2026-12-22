// A camera op's failure on its line: the panel's own words when it has them (state/camera.ts cameraErrorLine), else the
// hub's message and remedies (ErrorLine says those in the mode's units).

import { asOpError } from '../../../../api/rest.ts';
import { cameraErrorLine, type ErrorContext } from '../../../../state/camera.ts';
import { ErrorLine } from './ui.ts';

export { asOpError };

export function CamError({ error, ctx, what }: { error: unknown; ctx: ErrorContext; what?: string }) {
  if (!error) {
    return null;
  }
  const e = asOpError(error);
  const line = cameraErrorLine(e.code, e.message, ctx);
  return line ? <ErrorLine message={line} code={e.code} /> : <ErrorLine error={e} {...(what ? { what } : {})} />;
}
