// A QR code on a terminal, for a pairing link (`fr records pair`, design unify-u1 round 3). The encoder is
// packages/protocol/src/qr.ts, which the dashboard draws from too.

import type { QrCode } from '@fractonica/protocol';

export { qrAlignment, type QrCode, qrDataCodewords, qrEncode, type QrLevel } from '@fractonica/protocol';

/**
 * A QR code as lines of text, two rows of modules to a line of half blocks, with the quiet zone around it.
 *
 * A camera needs dark modules on a light ground whatever the terminal's theme is, so with `color` each line sets
 * black on white itself, by the fixed entries of the 256-colour table. Without it the text's own colours are used:
 * right on a light theme, inverted on a dark one.
 */
export function qrText(code: QrCode, opts: { color?: boolean; quiet?: number } = {}): string[] {
  const quiet = opts.quiet ?? 4;
  const lines: string[] = [];
  for (let y = -quiet; y < code.size + quiet; y += 2) {
    let row = '';
    for (let x = -quiet; x < code.size + quiet; x++) {
      const top = code.dark(x, y);
      const bottom = code.dark(x, y + 1);
      row += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(opts.color ? `\x1b[38;5;16;48;5;231m${row}\x1b[0m` : row);
  }
  return lines;
}
