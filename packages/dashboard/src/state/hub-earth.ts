// The Earth seen from the Moon (SPEC 19), as the iOS app draws it (its GlobeRenderer): whole, in the middle of the clock,
// or as the mirrored pair, each half of the disc beside its own mirror image. The astronomy, the land, the night and the
// Moon's shadow are the core's raster of inks (frc.moonView, rasterEarth, rasterMirror); this module only gives the inks
// their colours. The inks have hard edges, so the raster is made twice as fine as the picture and averaged.
//
// One picture lasts a Flavon: the Earth as it stands at the Flavon's start. earthPixels() is without a DOM and tested in
// node; paintEarths() puts it on canvases, for the dashboard and the device page alike.

import { type Core, Draw, Ink, Mirror, type MoonView } from '@fractonica/time/browser';

import { theme } from '../design/hub-tokens.ts';

/** The square a disc is drawn in, in radii: the core lays each disc of the pair in such a box. */
export const EARTH_BOX = 2.24;
/** The largest raster, a side: more is not seen, and costs the page its time. */
const MOST = 1440;
/** A picture that took longer than this is made without averaging from then on (an old tablet). */
const SLOW_MS = 160;

export interface EarthColours {
  /** Land by day and ocean by night; and the other two. */
  light: string;
  dark: string;
  limb: string;
}

/** The colours of the app's Globe, from the tokens. */
export function earthColours(): EarthColours {
  const c = theme().color;
  return { light: c.bone, dark: c.plate, limb: c.etch3 };
}

type Rgb = readonly [number, number, number];
const parts = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
/** How far the Moon's shadow takes the day towards the night's colours. */
const PENUMBRA = 0.28;

/** Four numbers for each ink: red, green, blue, and whether anything is there. */
function table(c: EarthColours): Float32Array {
  const light = parts(c.light);
  const dark = parts(c.dark);
  const out = new Float32Array(256 * 4);
  const set = (ink: number, colour: Rgb) => out.set([colour[0], colour[1], colour[2], 255], ink * 4);
  for (let ink = 0; ink < Ink.LIMB; ink++) {
    if (!(ink & Ink.EARTH)) {
      continue;
    }
    // Night inverts the two, so land by night is as the ocean by day
    const night = (ink & Ink.NIGHT) !== 0;
    const bright = ((ink & Ink.LAND) !== 0) !== night;
    const own = bright ? light : dark;
    const other = bright ? dark : light;
    set(ink, night ? own : ink & Ink.UMBRA ? other : ink & Ink.PENUMBRA ? mix(own, other, PENUMBRA) : own);
  }
  for (let ink: number = Ink.LIMB; ink < 256; ink++) {
    set(ink, ink === Ink.LIMB ? parts(c.limb) : light);
  }
  return out;
}

/**
 * The picture at `t`, `side` pixels a side, as RGBA: one for the whole Earth, two for the mirrored pair (its left half's
 * disc, its right half's). Null where the core has no view. `line`: the limb's width in the picture's pixels.
 */
export function earthPixels(core: Core, t: bigint, which: 'whole' | 'pair', side: number, line: number, colours: EarthColours, samples = 2): Uint8ClampedArray<ArrayBuffer>[] | null {
  const { frc } = core;
  const fine = side * samples;
  const style = { draw: Draw.LAND | Draw.NIGHT | Draw.SHADOW | Draw.LIMB, mirror: Mirror.VIEW, radius: fine / EARTH_BOX, line: Math.max(1, Math.round(line * samples)) };
  let inks: Uint8Array;
  try {
    const view: MoonView = frc.moonView(t);
    inks = which === 'whole' ? frc.rasterEarth(view, style, fine, fine) : frc.rasterMirror(view, style, fine, 2 * fine);
  } catch {
    return null;
  }
  const colour = table(colours);
  const out: Uint8ClampedArray<ArrayBuffer>[] = [];
  for (let part = 0; part < (which === 'whole' ? 1 : 2); part++) {
    const pixels = new Uint8ClampedArray(side * side * 4);
    const first = part * fine * fine;
    for (let y = 0, to = 0; y < side; y++) {
      for (let x = 0; x < side; x++, to += 4) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let sy = 0; sy < samples; sy++) {
          let at = first + (y * samples + sy) * fine + x * samples;
          for (let sx = 0; sx < samples; sx++) {
            const ink = inks[at++]! * 4;
            if (colour[ink + 3]) {
              r += colour[ink]!;
              g += colour[ink + 1]!;
              b += colour[ink + 2]!;
              a++;
            }
          }
        }
        if (a) {
          // the mean of what is there, as much of it as there is
          pixels[to] = r / a;
          pixels[to + 1] = g / a;
          pixels[to + 2] = b / a;
          pixels[to + 3] = (255 * a) / (samples * samples);
        }
      }
    }
    out.push(pixels);
  }
  return out;
}

let samples = 2;

/**
 * Puts the Earth at `t` (a Flavon's start; null: nothing) on its canvas, or the pair on its two, as sharp as the screen
 * is. What is there already is not drawn again, so it can be called at every redraw. `radius`: the disc's, in points, for
 * a limb as thick as the engraving.
 */
export function paintEarths(core: Core, t: bigint | null, canvases: readonly HTMLCanvasElement[]): void {
  const first = canvases[0];
  if (!first || first.clientWidth === 0) {
    return;
  }
  const density = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const side = Math.max(16, Math.min(Math.round(MOST / 2), Math.round(first.clientWidth * density)));
  const key = `${t ?? 'none'}/${side}`;
  if (canvases.every((c) => c.dataset.earth === key)) {
    return;
  }
  const from = performance.now();
  const pictures = t === null ? null : earthPixels(core, t, canvases.length === 1 ? 'whole' : 'pair', side, theme().line.engrave * density, earthColours(), samples);
  canvases.forEach((canvas, i) => {
    canvas.width = side;
    canvas.height = side;
    const pixels = pictures?.[i];
    if (pixels) {
      canvas.getContext('2d')?.putImageData(new ImageData(pixels, side, side), 0, 0);
    }
    canvas.dataset.earth = key;
  });
  if (performance.now() - from > SLOW_MS) {
    samples = 1;
  }
}
