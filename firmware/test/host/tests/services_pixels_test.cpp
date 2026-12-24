// PixelsService against FakeCore, a fake pixel chain and FakeSettings (design pixels-p1).
#include <cstdio>
#include <string>
#include <vector>

#include "fr/services/pixel_effects.hpp"
#include "fr/services/pixels_service.hpp"
#include "tests/fake_core.hpp"
#include "tests/scale_fakes.hpp"
#include "tests/test.hpp"

namespace {

using frt::FakeCore;
using frt::FakeSettings;
using frt::RecordingSink;

constexpr uint8_t kPort = 3;

class FakeChain final : public fr::hal::PixelOutput
{
public:
    explicit FakeChain(fr::hal::PixelFeatures f) : features_(f) {}

    fr::Status init(fr::Core &) override
    {
        ++inits;
        return {};
    }
    fr::hal::PixelFeatures features() const override { return features_; }
    fr::Status configure(uint16_t n, fr::hal::PixelOrder o) override
    {
        count = n;
        order = o;
        log.push_back("cfg" + std::to_string(n));
        return {};
    }
    fr::Status show(std::span<const fr::hal::Rgb> px, uint8_t brightness) override
    {
        shown.assign(px.begin(), px.end());
        bri = brightness;
        log.push_back("show");
        return {};
    }
    fr::Status play(const fr::hal::PixelEffect &e, uint8_t brightness) override
    {
        played = e;
        bri = brightness;
        log.push_back("play" + std::to_string(e.effect));
        return {};
    }
    fr::hal::Selftest selftest() override { return {}; }

    /** The shown colours as "ff0000 00ff00 ...". */
    std::string colours() const
    {
        std::string out;
        char buf[8];
        for (const auto &c : shown) {
            std::snprintf(buf, sizeof(buf), "%02x%02x%02x", c.r, c.g, c.b);
            out += (out.empty() ? "" : " ") + std::string(buf);
        }
        return out;
    }

    fr::hal::PixelFeatures features_;
    int inits = 0;
    uint16_t count = 0;
    fr::hal::PixelOrder order = fr::hal::PixelOrder::grb;
    std::vector<fr::hal::Rgb> shown;
    uint8_t bri = 0;
    fr::hal::PixelEffect played{};
    std::vector<std::string> log;
};

struct Rig {
    explicit Rig(fr::cap::PixelsConfig cfg = {.count = 3}, fr::hal::PixelFeatures f = {.max_count = 64, .effects = true})
        : chain(f), svc(chain, settings, cfg)
    {
        svc.attach(kPort, "ring", sink);
    }

    bool init() { return static_cast<bool>(svc.init(core)); }

    FakeCore core;
    FakeChain chain;
    FakeSettings settings;
    RecordingSink sink{core};
    fr::PixelsService svc;
};

fr::cap::PixelsSetArgs colour(uint32_t c)
{
    fr::cap::PixelsSetArgs a;
    a.has_color = true;
    a.color = c;
    return a;
}

fr::cap::PixelsConfigureArgs matrix(uint16_t w, uint16_t h, fr::cap::PixelsLayout l, fr::cap::PixelsOrigin o)
{
    fr::cap::PixelsConfigureArgs a;
    a.has_count = true;
    a.count = static_cast<uint16_t>(w * h);
    a.has_layout = true;
    a.layout = l;
    a.has_width = true;
    a.width = w;
    a.has_height = true;
    a.height = h;
    a.has_origin = true;
    a.origin = o;
    return a;
}

}  // namespace

TEST(pixels_init_configures_and_shows_dark_at_boot_brightness)
{
    Rig r;
    REQUIRE(r.init());
    CHECK_EQ(r.chain.count, 3);
    CHECK_EQ(r.chain.colours(), "000000 000000 000000");
    CHECK_EQ(r.chain.bri, 64);  // config brightness
    CHECK_EQ(r.svc.traits().max_count, 64);
}

TEST(pixels_set_paints_the_chain_and_reports_changes)
{
    Rig r;
    REQUIRE(r.init());
    CHECK(r.svc.set(colour(0x200000)));
    CHECK_EQ(r.chain.colours(), "200000 200000 200000");
    fr::cap::PixelsSetArgs b;
    b.has_brightness = true;
    b.brightness = 200;
    CHECK(r.svc.set(b));
    CHECK_EQ(r.chain.bri, 200);
    fr::cap::PixelsSetArgs off;
    off.has_on = true;
    off.on = false;
    CHECK(r.svc.set(off));
    CHECK_EQ(r.chain.bri, 0);  // dark, the picture kept
    CHECK_EQ(r.chain.colours(), "200000 200000 200000");
}

TEST(pixels_brightness_is_capped)
{
    Rig r({.max_brightness = 100, .brightness = 64, .count = 3});
    REQUIRE(r.init());
    fr::cap::PixelsSetArgs b;
    b.has_brightness = true;
    b.brightness = 255;
    CHECK(r.svc.set(b));
    CHECK_EQ(r.svc.brightness(), 100);
}

TEST(pixels_fill_and_raw_pixels)
{
    Rig r;
    REQUIRE(r.init());
    fr::cap::PixelsFillArgs f{.start = 1, .len = 5, .color = 0x00FF00};
    CHECK(r.svc.fill(f));
    CHECK_EQ(r.chain.colours(), "000000 00ff00 00ff00");
    const uint8_t data[] = {1, 2, 3, 4, 5, 6};
    fr::cap::PixelsPixelsArgs p{.start = 0, .data = data};
    CHECK(r.svc.pixels(p));
    CHECK_EQ(r.chain.colours(), "010203 040506 00ff00");
    fr::cap::PixelsPixelsArgs past{.start = 2, .data = data};
    CHECK(!r.svc.pixels(past));  // two pixels from the last one
    fr::cap::PixelsPixelsArgs odd{.start = 0, .data = std::span<const uint8_t>(data, 4)};
    CHECK(!r.svc.pixels(odd));
    fr::cap::PixelsFillArgs beyond{.start = 3, .len = 1, .color = 0};
    CHECK(!r.svc.fill(beyond));
}

TEST(pixels_configure_is_kept_and_reported)
{
    Rig r;
    REQUIRE(r.init());
    r.sink.clear();
    fr::cap::PixelsConfigureArgs a;
    a.has_count = true;
    a.count = 8;
    a.has_order = true;
    a.order = fr::cap::PixelsColorOrder::rgb;
    CHECK(r.svc.configure(a));
    CHECK_EQ(r.chain.count, 8);
    CHECK(r.chain.order == fr::hal::PixelOrder::rgb);
    CHECK_EQ(r.sink.log.size(), 2u);  // count and order
    CHECK_EQ(r.settings.kept.at("pxc.p3"), 8 | 1 << 16);

    // A second service on the same store starts with what was kept.
    FakeChain chain2({.max_count = 64, .effects = true});
    fr::PixelsService again(chain2, r.settings, {.count = 3});
    RecordingSink sink2{r.core};
    again.attach(kPort, "ring", sink2);
    REQUIRE(again.init(r.core));
    CHECK_EQ(again.count(), 8);
    CHECK(again.order() == fr::cap::PixelsColorOrder::rgb);
}

// The ESP32-CAM's lesson (2026-12-22): 7 KB for 1024 LEDs on every board with a chain left a camera with 64 of them too
// little RAM to send its pictures. The service itself stays small; the LEDs' colours are made for the driver's max.
TEST(pixels_service_is_small_and_makes_room_for_the_drivers_leds)
{
    CHECK(sizeof(fr::PixelsService) < 512);
    FakeCore core;
    FakeSettings settings;
    FakeChain chain({.max_count = 64});
    fr::PixelsService svc(chain, settings, {.count = 64});
    RecordingSink sink{core};
    svc.attach(kPort, "ring", sink);
    REQUIRE(svc.init(core));
    fr::cap::PixelsFillArgs last;
    last.start = 63;
    last.len = 1;
    last.color = 0x0000FF;
    CHECK(svc.fill(last));
    CHECK_EQ(chain.shown.size(), 64u);
    CHECK(chain.shown[63] == (fr::hal::Rgb{0, 0, 255}));
    fr::cap::PixelsPlayArgs p;  // rendered here, to the last LED
    p.effect = fr::cap::PixelsEffect::fire;
    p.period_ms = 1000;
    CHECK(svc.play(p));
    core.advance_ms(200);
    CHECK_EQ(chain.shown.size(), 64u);
}

TEST(pixels_without_a_chain_refuses_every_command)
{
    FakeCore core;
    FakeSettings settings;
    FakeChain chain({.max_count = 0});
    fr::PixelsService svc(chain, settings, {.count = 3});
    RecordingSink sink{core};
    svc.attach(kPort, "ring", sink);
    CHECK(!svc.init(core));
    CHECK(!svc.set(colour(0xFF0000)));
    fr::cap::PixelsFillArgs f;
    f.start = 0;
    f.len = 1;
    f.color = 1;
    CHECK(!svc.fill(f));
    const uint8_t rgb[3] = {1, 2, 3};
    fr::cap::PixelsPixelsArgs px;
    px.start = 0;
    px.data = rgb;
    CHECK(!svc.pixels(px));
    CHECK(!svc.configure(matrix(8, 8, fr::cap::PixelsLayout::serpentine, fr::cap::PixelsOrigin::top_left)));
    fr::cap::PixelsPlayArgs p;
    p.effect = fr::cap::PixelsEffect::rainbow;
    p.period_ms = 1000;
    CHECK(!svc.play(p));
}

TEST(pixels_configure_refuses_what_does_not_fit)
{
    Rig r;
    REQUIRE(r.init());
    fr::cap::PixelsConfigureArgs a;
    a.has_count = true;
    a.count = 65;  // past max_count
    CHECK(!r.svc.configure(a));
    CHECK(r.svc.configure(matrix(8, 8, fr::cap::PixelsLayout::serpentine, fr::cap::PixelsOrigin::top_left)));
    fr::cap::PixelsConfigureArgs wrong = matrix(8, 7, fr::cap::PixelsLayout::serpentine, fr::cap::PixelsOrigin::top_left);
    wrong.count = 64;  // 8 x 7 is not 64
    CHECK(!r.svc.configure(wrong));
    CHECK_EQ(r.svc.count(), 64);  // the 8x8 one stayed
}

TEST(pixels_matrix_index_serpentine_and_origins)
{
    Rig r;
    REQUIRE(r.init());
    REQUIRE(r.svc.configure(matrix(4, 3, fr::cap::PixelsLayout::progressive, fr::cap::PixelsOrigin::top_left)));
    CHECK_EQ(r.svc.index_of(0, 0), 0);
    CHECK_EQ(r.svc.index_of(3, 0), 3);
    CHECK_EQ(r.svc.index_of(0, 1), 4);
    REQUIRE(r.svc.configure(matrix(4, 3, fr::cap::PixelsLayout::serpentine, fr::cap::PixelsOrigin::top_left)));
    CHECK_EQ(r.svc.index_of(0, 1), 7);  // the second row runs back
    CHECK_EQ(r.svc.index_of(3, 1), 4);
    CHECK_EQ(r.svc.index_of(0, 2), 8);
    REQUIRE(r.svc.configure(matrix(4, 3, fr::cap::PixelsLayout::progressive, fr::cap::PixelsOrigin::bottom_right)));
    CHECK_EQ(r.svc.index_of(3, 2), 0);
    CHECK_EQ(r.svc.index_of(0, 0), 11);
}

TEST(pixels_bitmap_draws_over_the_matrix)
{
    Rig r;
    REQUIRE(r.init());
    REQUIRE(r.svc.configure(matrix(3, 2, fr::cap::PixelsLayout::serpentine, fr::cap::PixelsOrigin::top_left)));
    const uint8_t bits[] = {0b10100000, 0b01000000};  // X.X / .X.
    fr::cap::PixelsBitmapArgs b{.data = bits, .color = 0xFF0000, .bg = 0x000001};
    CHECK(r.svc.bitmap(b));
    // Chain order: row 0 left to right, row 1 right to left.
    CHECK_EQ(r.chain.colours(), "ff0000 000001 ff0000 000001 ff0000 000001");
    const uint8_t short_bits[] = {0};
    fr::cap::PixelsBitmapArgs bad{.data = short_bits};
    CHECK(!r.svc.bitmap(bad));
}

TEST(pixels_bitmap_is_refused_on_a_strip)
{
    Rig r;
    REQUIRE(r.init());
    const uint8_t bits[] = {0xFF};
    fr::cap::PixelsBitmapArgs b{.data = bits};
    CHECK(!r.svc.bitmap(b));
}

TEST(pixels_play_runs_on_the_driver_and_a_count_ends_it)
{
    Rig r;
    REQUIRE(r.init());
    REQUIRE(r.svc.set(colour(0x101010)));
    r.sink.clear();
    fr::cap::PixelsPlayArgs p;
    p.effect = fr::cap::PixelsEffect::wipe;
    p.period_ms = 500;
    p.count = 2;
    CHECK(r.svc.play(p));
    CHECK_EQ(r.chain.log.back(), "play5");
    CHECK(r.chain.played.color == (fr::hal::Rgb{0x10, 0x10, 0x10}));  // the solid colour by default
    CHECK(r.svc.effect() == fr::cap::PixelsEffect::wipe);
    r.core.advance_ms(999);
    CHECK(r.svc.effect() == fr::cap::PixelsEffect::wipe);
    r.core.advance_ms(1);
    CHECK(r.svc.effect() == fr::cap::PixelsEffect::none);
    CHECK_EQ(r.chain.log.back(), "show");
    bool done = false;
    for (const auto &e : r.sink.log) {
        done = done || (e.is_event && e.id == 1 && frt::field_u(e.bytes, 1) == 5);
    }
    CHECK(done);
}

TEST(pixels_steady_commands_end_an_effect_without_effect_done)
{
    Rig r;
    REQUIRE(r.init());
    fr::cap::PixelsPlayArgs p;
    p.effect = fr::cap::PixelsEffect::rainbow;
    CHECK(r.svc.play(p));
    r.sink.clear();
    CHECK(r.svc.stop());
    CHECK(r.svc.effect() == fr::cap::PixelsEffect::none);
    CHECK_EQ(r.chain.log.back(), "show");
    for (const auto &e : r.sink.log) {
        CHECK(!e.is_event);
    }
    CHECK(r.svc.stop());  // nothing runs: OK
}

TEST(pixels_play_renders_here_without_driver_effects)
{
    Rig r({.count = 4}, {.max_count = 8, .effects = false});
    REQUIRE(r.init());
    fr::cap::PixelsPlayArgs p;
    p.effect = fr::cap::PixelsEffect::wipe;
    p.has_color = true;
    p.color = 0xC80000;
    p.has_color2 = true;
    p.color2 = 0x00000A;
    p.period_ms = 1000;
    CHECK(r.svc.play(p));
    // The first frame at once: one LED of four lit; the driver's play is never called.
    CHECK_EQ(r.chain.colours(), "c80000 00000a 00000a 00000a");
    for (const auto &l : r.chain.log) {
        CHECK(l.rfind("play", 0) != 0);
    }
    r.core.advance_ms(500);  // 25 frames later, halfway: three lit
    CHECK_EQ(r.chain.colours(), "c80000 c80000 c80000 00000a");
    CHECK(r.svc.stop());
    const size_t shows = r.chain.log.size();
    r.core.advance_ms(100);
    CHECK_EQ(r.chain.log.size(), shows);  // no frames after stop
}

// The same frames as the STM32's engine (hosts: link/proto/src/effects.rs, its tests): the two engines must agree.
namespace {

std::string fx(uint8_t effect, uint32_t t_ms, bool reverse = false)
{
    fr::hal::PixelEffect e{.effect = effect, .color = {200, 0, 0}, .color2 = {0, 0, 10}, .period_ms = 1000, .size = 2, .density = 50, .reverse = reverse};
    std::array<fr::hal::Rgb, 4> out{};
    std::array<uint8_t, 4> level{};
    uint32_t rng = 0x2545F491u;
    fr::pixels::render(e, t_ms, out, level, rng);
    std::string s;
    char buf[16];
    for (const auto &c : out) {
        std::snprintf(buf, sizeof(buf), "%s%u,%u,%u", s.empty() ? "" : " ", c.r, c.g, c.b);
        s += buf;
    }
    return s;
}

}  // namespace

TEST(pixel_effects_match_the_stm32_engine)
{
    CHECK(fr::pixels::scale({255, 128, 0}, 128) == (fr::hal::Rgb{128, 64, 0}));
    CHECK(fr::pixels::mix({0, 0, 0}, {255, 255, 255}, 255) == (fr::hal::Rgb{255, 255, 255}));
    CHECK(fr::pixels::wheel(0) == (fr::hal::Rgb{255, 0, 0}));
    CHECK(fr::pixels::wheel(85) == (fr::hal::Rgb{0, 255, 0}));
    CHECK(fr::pixels::wheel(170) == (fr::hal::Rgb{0, 0, 255}));
    CHECK_EQ(fx(fr::pixels::kSolid, 0), "200,0,0 200,0,0 200,0,0 200,0,0");
    CHECK_EQ(fx(fr::pixels::kBreathe, 0), "0,0,0 0,0,0 0,0,0 0,0,0");
    CHECK_EQ(fx(fr::pixels::kRainbow, 0), "255,0,0 255,0,0 255,0,0 255,0,0");
    CHECK_EQ(fx(fr::pixels::kWipe, 0), "200,0,0 0,0,10 0,0,10 0,0,10");
    CHECK_EQ(fx(fr::pixels::kWipe, 999), "200,0,0 200,0,0 200,0,0 200,0,0");
    CHECK_EQ(fx(fr::pixels::kWipe, 0, true), "0,0,10 0,0,10 0,0,10 200,0,0");
    CHECK_EQ(fx(fr::pixels::kTheater, 0), "200,0,0 0,0,10 0,0,10 200,0,0");
    CHECK_EQ(fx(fr::pixels::kComet, 0), "200,0,0 0,0,10 0,0,10 100,0,0");
    CHECK_EQ(fx(fr::pixels::kGradient, 0).substr(0, 7), "200,0,0");
    CHECK_EQ(fx(fr::pixels::kTest, 0), "255,255,255 255,0,0 255,0,0 255,0,0");
    const std::string scan = fx(fr::pixels::kScanner, 500);
    CHECK_EQ(scan.substr(scan.rfind(' ') + 1), "200,0,0");
}
