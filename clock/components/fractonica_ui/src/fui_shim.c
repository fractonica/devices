/*
 * fui_shim.c - STAND-INS for what the core does not offer yet (AGENTS.md
 * section 10, where each is requested with the exact signature wanted).
 * Every function here is to be deleted when the core answers, and its
 * callers pointed at the core's call.
 *
 * fui_shim_format_span_to: a countdown read at a step (fui_ui_set_step) must
 * not show a part finer than the step's unit ("6ι", not "6ι 16λ", at the
 * Preon), and frc_format_span limits only the NUMBER of parts. The stand-in
 * does no formatting of its own: it cuts the span toward zero to whole units
 * of `finest` (frc_unit_blinks) and lets the core write it; a span under one
 * such unit is written by frc_format_span_in_unit ("0ι"), since the cut span
 * would read "0ν", a unit the face does not show. Every unit of the ladder is
 * a whole number of the next finer one, so the parts of the cut span finer
 * than `finest` are zero and frc_format_span leaves them out.
 *
 * fui_shim_format_helion_meaning, fui_shim_format_helion_shown: the paper
 * face writes what the Helion's name means under it (the owner's choice,
 * 2026-12-04, as the iOS app's NOW does). SPEC S15.7 names the 77 Helions
 * (frc_format_helion_name) and says nothing of what the names mean, and the
 * owner chose to show the last one, Jesus (77), as the Name, "YHWH", "he who
 * is", where the circle of names closes. The texts are the iOS app's
 * (ios/App/Model/ShimCoreGaps.swift, helionMeanings, closingName,
 * closingMeaning), letter for letter, so the two clients agree until the
 * core writes them.
 *
 * fui_shim_glyph5_*: the two-stroke balanced QUINARY phase glyph (48
 * states). The owner replaced the pair of two-stroke ternary glyphs (SPEC S4,
 * S9: 16 x 16 states) with ONE such glyph, and the Sun's three with two
 * (2026-12-08, settled in web/lab/quinary-glyphs); the core counts and draws
 * only the ternary ones. The count is SPEC S4.1 with base 5: two strokes hold
 * -M..M, M = (5^2 - 1) / 2 = 12, a cycle has 4M = 48 states (rising 0..12,
 * falling 11..-11 with the dot, -12, rising -11..-1); the state at phase p
 * is floor(48 p), and the next one begins at the core's first microsecond of
 * its phase (frc_time_at_phase). The glyph, the owner's settled defaults: one
 * stem 5 u; the least significant digit at its top end, the other at its
 * bottom; 0 a bar across the stem 0.75 u in from the end (half-width 1); 1 /
 * -1 a convex half circle (radius 1, bulging away from the glyph, drawn in
 * by its radius so every glyph has one height); 2 / -2 a concave one (bulging
 * into the glyph); positive digits on the left, negative on the right; ink
 * 0.3 u, round caps; the dot (radius 0.3 at y = -1.75) on the falling
 * branch. The same construction as the web's
 * (web/public/app/model/shim-quinary-glyph.js) and the iOS app's
 * (ShimCoreGaps.quinaryOutline), so the three clients agree until the core
 * draws it.
 */
#include "fui_i.h"

#include <string.h>

int fui_shim_format_span_to(const frc_span_t *span, uint8_t max_parts, frc_unit_t finest, char *buf, size_t size)
{
    uint64_t unit = frc_unit_blinks(finest); /* 0 when `finest` is not a unit */
    frc_span_t cut;

    if (span == NULL || unit <= 1) {
        return frc_format_span(span, max_parts, buf, size); /* the Blink: no cut (decimals kept) */
    }
    cut.negative = span->negative;
    cut.blinks = span->blinks - span->blinks % unit;
    cut.frac = 0;
    if (cut.blinks == 0) {
        return frc_format_span_in_unit(span, finest, buf, size);
    }
    return frc_format_span(&cut, max_parts, buf, size);
}

/* What the name of each Helion means in Hebrew, in the core's order (Adam
 * ... Jesus): the usual glosses of the names of Luke 3:23-38. */
static const char *const helion_meanings[77] = {
    "man, of the ground", "appointed", "mortal man", "possession", "praise of God",            /* Adam ... Mahalaleel */
    "descent", "dedicated", "man of the spear", "powerful", "rest",                            /* Jared ... Noah */
    "name, renown", "healer", "possession", "sprout", "from beyond",                           /* Shem ... Eber */
    "division", "friend", "branch", "breathing hard", "wanderer",                              /* Peleg ... Terah */
    "father of many", "he laughs", "he holds the heel", "praise", "breach",                    /* Abraham ... Perez */
    "enclosed", "exalted", "red", "my kinsman is noble", "enchanter",                          /* Hezron ... Nahshon */
    "garment", "in him is strength", "servant", "gift", "beloved",                             /* Sala ... David */
    "he gave", "gift of YHWH", "numbered", "fullness", "God raises up",                        /* Nathan ... Eliakim */
    "YHWH is gracious", "he will add", "praise", "he has heard", "joined",                     /* Jonam ... Levi I */
    "gift", "YHWH is exalted", "my God is help", "YHWH is salvation", "watchful",              /* Matthat I ... Er */
    "God of measure", "diviner", "my witness", "my king", "my lamp",                           /* Elmadam ... Neri */
    "I asked of God", "seed of Babylon", "head, prince", "YHWH has been gracious", "praised",   /* Shealtiel ... Joda */
    "he will add", "heard", "gift of YHWH", "small", "brightness",                             /* Josech ... Naggai */
    "reserved by YHWH", "comfort", "carried", "gift of YHWH", "he will add",                   /* Esli ... Joseph II */
    "he answers", "my king", "joined", "gift", "ascent",                                       /* Jannai ... Heli */
    "he will add", "YHWH saves",                                                               /* Joseph III, Jesus */
};

/* The closing Helion: the last the core names (77, Jesus), shown as the Name. */
static int closing(uint8_t number)
{
    char name[FRC_HELION_NAME_SIZE];

    return number < 255 && frc_format_helion_name(number, name, sizeof name) > 0 &&
           frc_format_helion_name((uint8_t)(number + 1), name, sizeof name) <= 0;
}

static int put(const char *text, char *buf, size_t size)
{
    size_t n = strlen(text);

    if (buf == NULL || size <= n) {
        if (buf != NULL && size > 0) {
            buf[0] = '\0';
        }
        return FRC_ERR_BUFFER; /* as the core: buf NULL or too small */
    }
    memcpy(buf, text, n + 1);
    return (int)n;
}

int fui_shim_format_helion_shown(uint8_t number, char *buf, size_t size)
{
    return closing(number) ? put("YHWH", buf, size) : frc_format_helion_name(number, buf, size);
}

int fui_shim_format_helion_meaning(uint8_t number, char *buf, size_t size)
{
    char name[FRC_HELION_NAME_SIZE];

    if (number < 1 || number > 77 || frc_format_helion_name(number, name, sizeof name) <= 0) {
        if (buf != NULL && size > 0) {
            buf[0] = '\0';
        }
        return FRC_ERR_ARG;
    }
    return put(closing(number) ? "he who is" : helion_meanings[number - 1], buf, size);
}

/* ---- the two-stroke balanced quinary glyph (48 states) ------------------ */

#define Q5_M 12 /* (5^2 - 1) / 2: the largest value of two quinary strokes */

uint8_t fui_shim_glyph5_of_phase(frc_frac_t phase)
{
    return (uint8_t)(((uint64_t)phase * FUI_SHIM_GLYPH5_STATES) >> 32);
}

/* The first phase of `state` out of `states` a cycle: ceil(state / states). */
static frc_frac_t first_phase(uint64_t state, uint64_t states)
{
    return (frc_frac_t)(((state << 32) + states - 1u) / states);
}

frc_status_t fui_shim_glyph5_at(const frc_catalogue_t *cat, frc_time_t t, uint8_t level, uint8_t *state,
                                frc_time_t *next_change)
{
    frc_cycle_t cycle;
    frc_status_t st = frc_cycle_at(cat, t, level, &cycle);
    uint8_t s;

    if (st != FRC_OK) {
        return st;
    }
    s = fui_shim_glyph5_of_phase(cycle.phase);
    if (state != NULL) {
        *state = s;
    }
    if (next_change != NULL) {
        *next_change = cycle.end; /* the last state ends with the cycle */
        if (s + 1u < FUI_SHIM_GLYPH5_STATES) {
            frc_time_t at = frc_time_at_phase(cat, level, cycle.cycle, first_phase(s + 1u, FUI_SHIM_GLYPH5_STATES));

            if (at != FRC_TIME_NONE) {
                *next_change = at;
            }
        }
    }
    return FRC_OK;
}

frc_status_t fui_shim_sync_glyph5_odometer(const frc_catalogue_t *cat, frc_time_t t, uint8_t digits, uint8_t *out,
                                           frc_time_t *next_change)
{
    frc_sync_t sync;
    frc_status_t st;
    uint64_t states = 1, state, rest;
    uint8_t i;

    if (digits == 0 || digits > 4 || out == NULL) { /* 48^4 states a sync: the 64-bit products still fit */
        return FRC_ERR_ARG;
    }
    st = frc_sync_at(cat, t, &sync);
    if (st != FRC_OK) {
        return st;
    }
    for (i = 0; i < digits; i++) {
        states *= FUI_SHIM_GLYPH5_STATES;
    }
    state = ((uint64_t)sync.phase * states) >> 32;
    for (i = digits, rest = state; i > 0; i--, rest /= FUI_SHIM_GLYPH5_STATES) {
        out[i - 1] = (uint8_t)(rest % FUI_SHIM_GLYPH5_STATES); /* coarsest first, as the core's odometers */
    }
    if (next_change != NULL) {
        *next_change = sync.end;
        if (state + 1u < states) {
            frc_time_t at = frc_time_at_sync_phase(cat, sync.sync, first_phase(state + 1u, states));

            if (at != FRC_TIME_NONE) {
                *next_change = at;
            }
        }
    }
    return FRC_OK;
}

uint8_t fui_shim_glyph5_state(uint8_t index, int8_t *value)
{
    int v;
    uint8_t dotted;

    index = (uint8_t)(index % FUI_SHIM_GLYPH5_STATES);
    if (index <= Q5_M) {
        v = index;
        dotted = 0;
    } else if (index < 3 * Q5_M) {
        v = 2 * Q5_M - index;
        dotted = 1;
    } else {
        v = index - 4 * Q5_M;
        dotted = 0;
    }
    if (value != NULL) {
        *value = (int8_t)v;
    }
    return dotted;
}

void fui_shim_glyph5_digits(int8_t value, int8_t *low, int8_t *high)
{
    int l = ((value + 2) % 5 + 5) % 5 - 2;

    *low = (int8_t)l;
    *high = (int8_t)((value - l) / 5);
}

/* r cos and r sin of k x 11.25 degrees, k = 0..8, for r = 1 u (100
 * hundredths), rounded: a quarter of a half circle in 16 steps. */
static const int8_t q5_cos16[9] = { 100, 98, 92, 83, 71, 56, 38, 20, 0 };

static int16_t q5_cos(int k) /* k = 0..16 */
{
    return (int16_t)(k <= 8 ? q5_cos16[k] : -q5_cos16[16 - k]);
}

static int16_t q5_sin(int k)
{
    return (int16_t)(k <= 8 ? q5_cos16[8 - k] : q5_cos16[k - 8]);
}

/* The stroke of `digit` at the top (top != 0) or bottom end of the stem. */
static void q5_end(int8_t digit, int top, int stride, frc_segment_sink_t sink, void *ctx)
{
    const int16_t r = FUI_SHIM_GLYPH5_REACH / 2;
    int convex = digit == 1 || digit == -1;
    int16_t y = top ? (int16_t)(convex ? r : 0) : (int16_t)(convex ? FUI_SHIM_GLYPH5_STEM - r : FUI_SHIM_GLYPH5_STEM);
    int side, outward, bulge, k;
    int16_t x0, y0;

    if (digit == 0) {
        int16_t across = top ? (int16_t)(y + FUI_SHIM_GLYPH5_CROSS) : (int16_t)(y - FUI_SHIM_GLYPH5_CROSS);

        sink(ctx, (int16_t)-FUI_SHIM_GLYPH5_BAR, across, FUI_SHIM_GLYPH5_BAR, across);
        return;
    }
    side = digit > 0 ? -1 : 1; /* positive arcs on the left */
    outward = top ? -1 : 1;    /* convex bulges away from the glyph: up at the top, down at the bottom */
    bulge = convex ? outward : -outward;
    /* the half circle from the stem (0, y) to (side x reach, y), its centre
     * (side x r, y): the point at k x 11.25 degrees round from the stem */
    x0 = 0;
    y0 = y;
    for (k = stride; k <= 16; k += stride) {
        int16_t x1 = (int16_t)(side * (r - q5_cos(k)));
        int16_t y1 = (int16_t)(y + bulge * q5_sin(k));

        sink(ctx, x0, y0, x1, y1);
        x0 = x1;
        y0 = y1;
    }
}

uint8_t fui_shim_glyph5_segments(uint8_t index, uint8_t curve_steps, frc_segment_sink_t sink, void *ctx)
{
    const int16_t r = FUI_SHIM_GLYPH5_REACH / 2;
    int8_t value, low, high;
    uint8_t dotted = fui_shim_glyph5_state(index, &value);
    int stride = curve_steps >= 16 ? 1 : curve_steps >= 8 ? 2 : 4;

    fui_shim_glyph5_digits(value, &low, &high);
    if (sink != NULL) {
        int16_t top = (int16_t)(low == 1 || low == -1 ? r : 0);
        int16_t bottom = (int16_t)(high == 1 || high == -1 ? FUI_SHIM_GLYPH5_STEM - r : FUI_SHIM_GLYPH5_STEM);

        sink(ctx, 0, top, 0, bottom);
        q5_end(low, 1, stride, sink, ctx);
        q5_end(high, 0, stride, sink, ctx);
    }
    return dotted;
}
