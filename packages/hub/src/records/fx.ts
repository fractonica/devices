// `fx`: the Fractonica reading of a record's `time`, for display (design unify-u1 D1, spec 12 §12.3). Every word and
// number in it is an answer of the temporal core (@fractonica/time, the vendored C core): this file only picks which
// answers a record carries and lays three terms side by side. It is derived from `time`, never part of a record's
// version, so the store recomputes it for every stored record when its shape or the core's SPEC changes (store.ts).

import { type Core, DateForm, loadCore, PentadForm, Unit } from '@fractonica/time';

/**
 * The shape of `fx`. 3 adds `helion` and reads through the temporal core (1 and 2 were the journal hub's, which read
 * through the old web app's modules: `stamp` and `clock`, then `pentad`).
 */
export const FX_SHAPE = 3;

export interface Fx {
  /** The letter address down to the Preon, "α#6 β#4 γ#4 δ#2 ε#7 34η 29ι" (SPEC §15.3). It never carries the Pentad. */
  stamp: string | null;
  /** The minor clock: the Helion's number in its Nuclide, then Preons and Flavons completed, "34η 29ι 8λ". */
  clock: string | null;
  /** The Pentad of the solar sync the moment falls in (SPEC §7.5); `helion` is the Helion's place in it. */
  pentad: { index: number; name: string; short: string; helion: number } | null;
  /** The Helion: its number in its Nuclide and its name, { number: 34, name: "Jesse" }. */
  helion: { number: number; name: string } | null;
}

const NONE: Fx = { stamp: null, clock: null, pentad: null, helion: null };

/** Reads `fx` for a time in Unix seconds; every field is null outside the catalogue. */
export type FxReader = ((time: number) => Fx) & {
  /** What a stored `fx` was made with: the shape and the SPEC the core implements, as in "3:3.0.0". */
  readonly version: string;
};

export function fxReader(core: Core): FxReader {
  const { frc, cat } = core;
  const read = (time: number): Fx => {
    if (!Number.isFinite(time)) {
      return { ...NONE };
    }
    try {
      const t = BigInt(Math.round(time * 1e6));
      if (!cat.contains(t)) {
        return { ...NONE };
      }
      const date = cat.dateAt(t);
      const pentad = cat.pentadAt(t);
      return {
        stamp: frc.formatDate(date, DateForm.LETTERS, Unit.PREON),
        clock: [Unit.HELION, Unit.PREON, Unit.FLAVON].map((unit) => frc.formatDateTerm(date, unit)).join(' '),
        pentad: {
          index: pentad.index,
          name: frc.formatPentad(pentad, PentadForm.FULL, false),
          short: frc.formatPentad(pentad, PentadForm.SHORT, false),
          helion: pentad.helion,
        },
        helion: { number: date.eta, name: frc.formatHelionName(date.eta) },
      };
    } catch {
      return { ...NONE };
    }
  };
  return Object.assign(read, { version: `${FX_SHAPE}:${frc.specVersion}` });
}

/** The reader over the hub's own copy of the core (loaded once per process). */
export async function loadFx(): Promise<FxReader> {
  return fxReader(await loadCore());
}
