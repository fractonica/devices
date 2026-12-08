/*
 * fui_face_mono400.c - the texts and the Pentad's mark round the 400 x 300
 * paper face's NOW (FUI_FACE_MONO400X300; the wave in the middle is
 * fui_i_wave, fui_instrument.c). The owner's layout (2026-12-04; the corners
 * of 2026-11-24 before it):
 *
 *                       JESSE              ⊕ 13:57     the Helion's name; EARTH's time
 *                        GIFT                          what the name means
 *
 *                     (the wave)
 *
 *      ⬠        ε#7        34η        29ι              the Pentad's mark, the Nuclide,
 *      II                                              the Helion, the Preon
 *
 * Each count is one term of the stamp as the core writes it
 * (frc_format_date_term): the Nuclide is an ordinal in its Delta ("ε#7",
 * 1..13 since SPEC 3.0.0), the Helion an ordinal in its Nuclide ("34η",
 * 1..77), the Preon a count of the Preons done in the Helion ("29ι",
 * 0..35). The monoline stroke font fui_font_line (the owner's choice): 28 px
 * capitals, a 3 px pen. The bottom row stands on the line MARGIN above the
 * panel's edge: the mark at the left edge, the Preon ending at the right,
 * the Nuclide and the Helion centred between them where the four stand
 * evenly apart at their widest ("ε#13" 64 px of ink, "77η" 48, "35ι" 40, the
 * mark 60): each keeps its place whatever it says. With a step coarser than the Preon (the Helion's,
 * theta's) the Preon is finer than the step and is not shown.
 *
 * The Pentad's mark (SPEC S7.5, reference/js ui/pentad.js): a regular
 * pentagon standing on its base round the core's numeral (28 px, serifed)
 * (FRC_PENTAD_NUMERAL: "I", "II", "III"); the Hypopentad's is a square, empty
 * (the core writes no numeral for it). Nothing when the core has no Pentad.
 *
 * The Helion's name (SPEC S15.7, frc_format_helion_name: "Jesse", 34) at the
 * top centre, in capitals the counts' size, its caps' top MARGIN from the
 * edge, and under it, small (14 px capitals, a 1 px pen), what the name means
 * in Hebrew ("gift"); both hold until the Helion ends. The last Helion (77,
 * Jesus) shows the Name instead, "YHWH", "he who is", where the circle of
 * names closes (the owner's choice, 2026-12-04, as the iOS app's NOW; the
 * texts are the shim's until the core writes them: fui_shim.c). The wave
 * keeps 4 px clear of the meaning's cell and of the counts' (85 px from the
 * centre, fui_i_wave_goal), in both modes.
 *
 * EARTH adds the civil time, small (the same font at 14 px), in the top
 * right corner on the name's baseline. Minutes at a step coarser than the
 * Flavon, seconds otherwise.
 *
 * Without a reading nothing is written here: the centre says why.
 */
#include "fui_i.h"

#define MARGIN    8   /* from the panel's edges to the ink                  */
#define MEANING_GAP 6 /* from the name's baseline to the meaning's capitals */
#define NUCLIDE_X 157 /* the centres of the Nuclide's and the Helion's      */
#define HELION_X  271 /* counts in the bottom row (see above): 57 px apart  */

/* The monoline font's sizes here: the counts (0), and the Pentad's numeral
 * and the Helion's name (1, capitals) at 2 px per dot (28 px capitals, a
 * 3 px pen), the Earth time (2) and the name's meaning (3, capitals) at 1
 * (14 px, a 1 px pen). */
static fui_text_style_t corner_style(const fui_painter_t *p, int which)
{
    fui_text_style_t s = fui_i_style(p, which == 2 ? FUI_STYLE_EARTH
                                        : which == 0 ? FUI_STYLE_READING_BIG
                                                     : FUI_STYLE_NAME);

    s.font = &fui_font_line;
    s.scale = (uint8_t)(which >= 2 ? 1 : 2);
    return s;
}

int fui_i_paper_name(const fui_ui_t *ui, fui_text_style_t *style)
{
    fui_painter_t p;

    fui_i_painter_init(&p, ui, NULL);
    *style = corner_style(&p, 1);
    return MARGIN - style->font->cap_top * style->scale;
}

int fui_i_paper_meaning(const fui_ui_t *ui, fui_text_style_t *style)
{
    fui_text_style_t name;
    int baseline = fui_i_paper_name(ui, &name) + name.font->baseline * name.scale;
    fui_painter_t p;

    fui_i_painter_init(&p, ui, NULL);
    *style = corner_style(&p, 3);
    return baseline + MEANING_GAP - style->font->cap_top * style->scale;
}

int fui_i_paper_counts(const fui_ui_t *ui, fui_text_style_t *style)
{
    fui_painter_t p;

    fui_i_painter_init(&p, ui, NULL);
    *style = corner_style(&p, 0);
    return fui_i_layout(ui->face)->info.height - MARGIN - style->font->baseline * style->scale;
}
#define MARK_BOX  60 /* the Pentad's mark: the reference's 12-unit box, px
                        (a pentagon 50 px tall: "III" at 3 px per dot fits) */
#define MARK_LINE FUI_FX(3)

/* One count of the bottom row: the term of `unit` at x, centred or
 * right-aligned. Holds until that unit's cycle ends. */
static void count(fui_painter_t *p, const frc_date_t *date, frc_unit_t unit, int x, fui_align_t align)
{
    fui_text_style_t big;
    int y = fui_i_paper_counts(p->ui, &big);
    char text[16];
    frc_cycle_t cycle;
    fui_str_t s;

    fui_i_str_init(&s, text, sizeof text);
    FUI_I_CORE(&s, frc_format_date_term(date, unit, at_, room_));
    fui_i_text(p, &big, x, y, align, text, s.len, 0);
    fui_i_line_until(p, frc_cycle_at(p->ui->cat, p->ui->t, frc_unit_level(unit), &cycle) == FRC_OK ? cycle.end
                                                                                                     : FRC_TIME_NONE);
}

/* The Pentad's mark at the left end of the bottom row. */
static void pentad_mark(fui_painter_t *p)
{
    const fui_ui_t *ui = p->ui;
    const fui_layout_t *lay = p->lay;
    fui_text_style_t numeral = corner_style(p, 1);
    /* the reference's 12 x 12 box: a pentagon round (6, 6.55) of radius 5.55,
     * a square from 1.75 to 10.25; here MARK_BOX px, its bottom MARGIN up */
    /* (the base, at 11.04 units, is a 3 px band ending on the counts' last row) */
    int x0 = MARGIN, y0 = lay->info.height - MARGIN - 2 - (MARK_BOX * 1104) / 1200, i;
    fui_fx_t cx = FUI_FX(x0) + FUI_FX(MARK_BOX) / 2, cy = FUI_FX(y0) + (FUI_FX(MARK_BOX) * 655) / 1200;
    fui_fx_t r = (FUI_FX(MARK_BOX) * 555) / 1200, px[5], py[5];
    frc_pentad_t pentad;
    char text[8];
    int n;

    if (frc_pentad_at(ui->cat, ui->t, &pentad) != FRC_OK) {
        return;
    }
    fui_i_line_until(p, pentad.end);
    fui_i_mark(p, y0, lay->info.height - MARGIN + 2, &pentad.index, sizeof pentad.index);
    n = frc_format_pentad(&pentad, FRC_PENTAD_NUMERAL, 0, text, sizeof text);
    if (p->canvas) {
        if (pentad.index == 3) {
            /* the Hypopentad: a square of about the pentagon's weight */
            fui_fx_t a = FUI_FX(x0) + (FUI_FX(MARK_BOX) * 175) / 1200, b = FUI_FX(x0) + (FUI_FX(MARK_BOX) * 1025) / 1200;
            fui_fx_t ay = FUI_FX(y0) + (FUI_FX(MARK_BOX) * 175) / 1200, by = FUI_FX(y0) + (FUI_FX(MARK_BOX) * 1025) / 1200;

            px[0] = a; py[0] = ay;
            px[1] = b; py[1] = ay;
            px[2] = b; py[2] = by;
            px[3] = a; py[3] = by;
            for (i = 0; i < 4; i++) {
                fui_draw_line(p->canvas, px[i], py[i], px[(i + 1) % 4], py[(i + 1) % 4], MARK_LINE, p->theme->bone);
            }
        } else {
            for (i = 0; i < 5; i++) {
                /* from 12 o'clock, a fifth of a turn each (65536 a turn, 0 at 3 o'clock) */
                uint32_t angle = 0xC000u + (uint32_t)((i * FUI_TURN) / 5);

                px[i] = cx + (fui_fx_t)(((int64_t)r * fui_cos(angle)) >> 14);
                py[i] = cy + (fui_fx_t)(((int64_t)r * fui_sin(angle)) >> 14);
            }
            for (i = 0; i < 5; i++) {
                fui_draw_line(p->canvas, px[i], py[i], px[(i + 1) % 5], py[(i + 1) % 5], MARK_LINE, p->theme->bone);
            }
            for (i = 0; i < 5; i++) {
                /* round the corners the stacked lines leave notched */
                fui_fill_disc(p->canvas, px[i], py[i], FUI_FX(1.6), p->theme->bone);
            }
        }
    }
    /* the numeral's capitals centred at 6.3 of the box's 12 units down when
     * 21 px tall (a little above the pentagon's centre, 6.55, where it is
     * wider, so "III" keeps 2 px from both sides), at 6.6 when 28 px (its
     * serifs then keep 3 px from the slopes at the top) */
    {
        int caps = (numeral.font->baseline - numeral.font->cap_top) * numeral.scale;
        int centre = y0 + (MARK_BOX * (caps > 24 ? 66 : 63)) / 120;

        fui_i_text(p, &numeral, fui_i_px(cx), centre - numeral.font->cap_top * numeral.scale - caps / 2,
                   FUI_ALIGN_CENTER, text, n > 0 ? (size_t)n : 0, 0);
    }
}

void fui_i_now_corners(fui_painter_t *p)
{
    const fui_ui_t *ui = p->ui;
    const fui_layout_t *lay = p->lay;
    frc_date_t date;

    if (ui->status != FUI_STATUS_OK || frc_date_at(ui->cat, ui->t, &date) != FRC_OK) {
        return; /* the centre of the wave says why */
    }
    {
        /* the Helion's name, top centre, and what it means under it, until
         * the Helion ends */
        fui_text_style_t big, meaning;
        int y = fui_i_paper_name(ui, &big);
        char text[FUI_SHIM_HELION_MEANING_SIZE];
        frc_cycle_t cycle;
        frc_time_t end = frc_cycle_at(ui->cat, ui->t, frc_unit_level(FRC_UNIT_HELION), &cycle) == FRC_OK
                             ? cycle.end
                             : FRC_TIME_NONE;
        fui_str_t s;

        fui_i_str_init(&s, text, sizeof text);
        FUI_I_CORE(&s, fui_shim_format_helion_shown(date.eta, at_, room_));
        fui_i_text(p, &big, fui_i_px(lay->cx), y, FUI_ALIGN_CENTER, text, s.len, 0);
        fui_i_line_until(p, end);
        fui_i_str_init(&s, text, sizeof text);
        FUI_I_CORE(&s, fui_shim_format_helion_meaning(date.eta, at_, room_));
        {
            int under = fui_i_paper_meaning(ui, &meaning);

            fui_i_text(p, &meaning, fui_i_px(lay->cx), under, FUI_ALIGN_CENTER, text, s.len, 0);
        }
        fui_i_line_until(p, end);
        if (ui->mode == FUI_MODE_EARTH) {
            /* the civil time, small, top right, on the name's baseline */
            fui_text_style_t small = corner_style(p, 2);
            int seconds = fui_i_civil_seconds(ui);
            char civil[32];

            y += (big.font->baseline * big.scale) - (small.font->baseline * small.scale);
            fui_i_str_init(&s, civil, sizeof civil);
            fui_i_add_civil(&s, ui->t, ui->utc_offset_s, seconds ? FUI_CIVIL_TIME : FUI_CIVIL_MINUTE);
            fui_i_text(p, &small, lay->info.width - MARGIN, y, FUI_ALIGN_RIGHT, civil, s.len,
                       seconds ? FUI_LINE_SECONDS : 0u);
        }
    }
    pentad_mark(p);
    count(p, &date, FRC_UNIT_NUCLIDE, NUCLIDE_X, FUI_ALIGN_CENTER);
    count(p, &date, FRC_UNIT_HELION, HELION_X, FUI_ALIGN_CENTER);
    if (fui_i_finest_unit(ui) >= FRC_UNIT_PREON) {
        count(p, &date, FRC_UNIT_PREON, lay->info.width - MARGIN, FUI_ALIGN_RIGHT);
    }
}
