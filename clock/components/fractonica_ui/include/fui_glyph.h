/*
 * fui_glyph.h - phase glyphs and arcs taken from the core and put on a canvas.
 *
 * This is the GEOMETRY BOUNDARY of the library. The core owns the shapes:
 *   - a glyph's strokes come from frc_glyph_segments (SPEC S9.1), in
 *     hundredths of a design unit (the quinary glyph's, which every face
 *     shows, from its stand-in in fui_shim.c until the core draws it);
 *   - an arc comes from frc_arc_child / frc_arc_point as a float frc_arc_t.
 * Here they are scaled to pixels and handed to the integer rasteriser. The
 * arc conversion is the only float code in fractonica_ui.
 *
 * GLYPH SIZE: `u` is pixels per design unit in Q16 (FUI_U_PX(5) = 5 px).
 * Ink is 0.3 u wide. On the one-bit face use FUI_U_MONO (10/3 px: 1 px ink)
 * with the origin on a pixel centre, x and y ending in .5: stems and bars then
 * fall on whole pixel columns and rows (SPEC S9.2), a stem segment is exactly
 * 10 px, and the curves are 8-connected pixel runs. The quinary glyph on one
 * bit is drawn at whole pixels per unit (fui_glyph5_u), its origin on a pixel
 * centre: its stem, its half circles' ends and its bars' ends then fall on
 * pixel centres.
 */
#ifndef FUI_GLYPH_H
#define FUI_GLYPH_H

#include "fractonica.h"
#include "fui_raster.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Whole pixels per design unit as the Q16 the glyph functions take. */
#define FUI_U_PX(px) ((uint32_t)(px) << 16)
/** 10/3 px per unit: the one-bit face, 1 px ink (DESIGN.md S6). */
#define FUI_U_MONO 218453u

/**
 * Draw one glyph. (ox, oy) is where the glyph's origin goes: the TOP of its
 * stem (Q8 pixels). The glyph then spans x in [-2.15 u, 2.15 u] and y in
 * [-2.2 u, (3 strokes + 0.15) u] around it (frc_glyph_bounds).
 */
void fui_glyph_draw(fui_canvas_t *c, const frc_glyph_t *glyph, fui_fx_t ox, fui_fx_t oy,
                    uint32_t u, fui_color_t color);

/** The same from a state index (frc_glyph_from_index). */
void fui_glyph_draw_index(fui_canvas_t *c, uint16_t index, uint8_t strokes, fui_fx_t ox, fui_fx_t oy,
                          uint32_t u, fui_color_t color);

/**
 * Where the stem top goes so that the glyph BOX is centred on `cy`
 * (DESIGN.md S6: the box is centred on y = (3 d - 2.05) / 2 units).
 */
fui_fx_t fui_glyph_origin_y(fui_fx_t cy, uint8_t strokes, uint32_t u);

/*
 * THE QUINARY GLYPH: the two-stroke balanced quinary phase glyph (48 states)
 * that replaced the pair of two-stroke ternary glyphs (and the Sun's three:
 * two of these) on every face (the owner, 2026-12-08). Its outline is a
 * STAND-IN until the core draws it (src/fui_shim.c, AGENTS.md section 10):
 * one stem 5 u, a half circle (radius 1 u) or a bar at each end, ink 0.3 u,
 * the dot 1.75 u above the stem. Its box: x in [-2.15 u, 2.15 u], y in
 * [-2.05 u, 5.15 u] around the TOP of the stem, 7.2 u tall.
 */

/** Draw quinary state `state` (0..47), the top of its stem at (ox, oy) (Q8 px). */
void fui_glyph5_draw(fui_canvas_t *c, uint8_t state, fui_fx_t ox, fui_fx_t oy, uint32_t u, fui_color_t color);

/** Where the stem top goes so that the quinary glyph's box is centred on `cy`
 *  (1.475 u below the stem's top). */
fui_fx_t fui_glyph5_origin_y(fui_fx_t cy, uint32_t u);

/**
 * The `u` (Q16) at which a quinary glyph is as tall as the PAIR of two-stroke
 * ternary glyphs it replaced, drawn at `pair_u` (8.35 u, the dot included,
 * frc_glyph_bounds): x 1.16. `whole`: rounded to whole pixels (one bit: the
 * stem, the arcs' ends and the bars' ends then fall on pixel centres), at
 * least 2 px.
 */
uint32_t fui_glyph5_u(uint32_t pair_u, int whole);

#ifndef FRC_NO_FLOAT
/** Pixels as a float to Q8, rounded to nearest. */
fui_fx_t fui_fx_from_float(float pixels);
/** A core arc (radians, floats) as a rasteriser arc (65536 per turn, Q8). */
fui_arc_t fui_arc_from_frc(const frc_arc_t *arc);
#endif

#ifdef __cplusplus
}
#endif

#endif /* FUI_GLYPH_H */
