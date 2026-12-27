// Times as they are set for an app: a whole number of a unit of time, `5μ`. Reckoned in Blinks (ν), of which every unit
// from there to the Helion is a whole number (the core's factors; packages/device-page/test/mix.test.ts holds them to it).

export const SPAN_UNITS = [
  { letter: 'ν', title: 'Blink', blinks: 1 },
  { letter: 'μ', title: 'sub-Flavon', blinks: 13 },
  { letter: 'λ', title: 'Flavon', blinks: 65 },
  { letter: 'κ', title: 'sub-Preon', blinks: 325 },
  { letter: 'ι', title: 'Preon', blinks: 1625 },
  { letter: 'θ', title: 'sub-Helion', blinks: 6500 },
  { letter: 'η', title: 'Helion', blinks: 58500 },
] as const;
export type SpanUnit = (typeof SPAN_UNITS)[number]['letter'];

export interface AppSpan {
  n: number;
  unit: SpanUnit;
}

/** Other ways to write a unit: a terminal has no Greek. */
const WORDS: Readonly<Record<string, SpanUnit>> = {
  blink: 'ν', nu: 'ν', mu: 'μ', 'µ': 'μ', subflavon: 'μ', 'sub-flavon': 'μ', flavon: 'λ', lambda: 'λ', kappa: 'κ', 'sub-preon': 'κ',
  preon: 'ι', iota: 'ι', theta: 'θ', 'sub-helion': 'θ', helion: 'η', eta: 'η',
};
/** 77 Helions: longer is a Nuclide. */
const MOST = 77 * 58500;

export function parseSpan(text: string): AppSpan | null {
  const m = /^(\d{1,7})\s*([^\d\s]+)$/.exec(text.trim());
  if (!m) {
    return null;
  }
  const word = m[2]!.toLowerCase();
  const unit = SPAN_UNITS.find((u) => u.letter === word)?.letter ?? WORDS[word] ?? WORDS[word.replace(/s$/, '')];
  const span = unit && { n: Number(m[1]), unit };
  return span && blinksOf(span) <= MOST ? span : null;
}
export const formatSpan = (s: AppSpan): string => `${s.n}${s.unit}`;
export const blinksOf = (s: AppSpan): number => s.n * SPAN_UNITS.find((u) => u.letter === s.unit)!.blinks;
/** Of a text that is known to be one; 0 for one that is not. */
export const blinksIn = (text: string): number => {
  const s = parseSpan(text);
  return s ? blinksOf(s) : 0;
};
