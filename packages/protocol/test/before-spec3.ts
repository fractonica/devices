// SPEC 3.0.0 (factor sequence 5 5 5 13 7 11 9 4): vector A's stamp became α#6 β#4 γ#4 δ#2 ε#7 34η 29ι 8λ 8ν, and the
// examples in time_convert's input text with it (γ#9 is no Gamma any more). The registry checkpoints from before hash
// the ops as they were then.
import { z } from 'zod';

const OLD_INSTANT = z
  .string()
  .min(1)
  .describe(
    'an instant: now; Unix seconds (1791460800, 1791460800.25; a bare number is always seconds) or with a unit suffix (1791460800000ms, 1791460800000000us); a Fractonica stamp (α#6 β#4 γ#9 δ#3 ε#5 34η 29ι 21λ 3ν, ASCII a#6 b#4 … too); or a civil date (2026-10-08T12:00:00Z; without an offset, the hub\'s local zone)',
  );
const OLD_CONTEXT = OLD_INSTANT.optional().describe('the instant whose date completes a partial stamp such as ε#5 34η (default now)');

export function beforeSpec3<T extends { name: string; input: z.ZodType }>(ops: readonly T[]): T[] {
  return ops.map((o) => (o.name === 'time_convert' ? { ...o, input: (o.input as z.ZodObject).extend({ at: OLD_INSTANT, context: OLD_CONTEXT }) } : o));
}
