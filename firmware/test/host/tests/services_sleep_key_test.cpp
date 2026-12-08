// SleepKey (design sleep-key-s1) against FakeCore, a fake button, buzzer, chain and standby: the hold, an early release,
// the wait for the release, a press while it settles, an update running, the note after a wake, a button held at boot.
#include <string>
#include <vector>

#include "fr/services/sleep_key.hpp"
#include "tests/fake_core.hpp"
#include "tests/fixture_link.hpp"
#include "tests/scale_fakes.hpp"
#include "tests/test.hpp"

namespace {

using frt::FakeButton;
using frt::FakeCore;
using frt::FakeSettings;
using frt::RecordingSink;

class Tone final : public fr::hal::ToneOutput
{
public:
    fr::Status init(fr::Core &) override { return {}; }
    fr::Status play(uint16_t hz, uint16_t duty) override
    {
        if (duty > 0) {
            notes += (notes.empty() ? "" : " ") + std::to_string(hz);
        }
        return {};
    }
    fr::Status silence() override { return {}; }
    bool pitched() const override { return true; }
    bool volume() const override { return true; }
    uint16_t min_hz() const override { return 100; }
    uint16_t max_hz() const override { return 20000; }
    fr::hal::Selftest selftest() override { return {true, "fake"}; }

    std::string notes;
};

class Chain final : public fr::hal::PixelOutput
{
public:
    fr::Status init(fr::Core &) override { return {}; }
    fr::hal::PixelFeatures features() const override { return {.max_count = 6}; }
    fr::Status configure(uint16_t, fr::hal::PixelOrder) override { return {}; }
    fr::Status show(std::span<const fr::hal::Rgb> px, uint8_t brightness) override
    {
        lit = false;
        for (const auto &c : px) {
            lit = lit || (brightness > 0 && (c.r != 0 || c.g != 0 || c.b != 0));
        }
        return {};
    }
    fr::Status play(const fr::hal::PixelEffect &, uint8_t) override { return {}; }
    fr::hal::Selftest selftest() override { return {}; }

    bool lit = false;
};

class FakeStandby final : public fr::hal::Standby
{
public:
    bool woken() const override { return woke; }
    bool busy() const override { return updating; }
    void enter(int gpio, uint64_t hold) override
    {
        ++entered;
        wake = gpio;
        held = hold;
    }

    bool woke = false;
    bool updating = false;
    int entered = 0;
    int wake = -1;
    uint64_t held = 0;
};

struct Rig {
    Rig()
    {
        frt::fixture_link() = {};
        frt::fixture_link().core = &core;
        button.attach(1, "button", sink);
        buzzer.attach(2, "buzzer", sink);
        strip.attach(3, "strip", sink);
        key.bind_buzzer(buzzer);
        key.bind_light(strip);
    }
    bool init()
    {
        const bool ok = button.init(core) && buzzer.init(core) && strip.init(core) && key.init(core, standby);
        core.run_ready();
        return ok;
    }
    void light()
    {
        fr::cap::PixelsSetArgs a;
        a.has_on = a.on = a.has_color = true;
        a.color = 0x00ff00;
        (void)strip.set(a);
    }
    void edge(bool pressed)
    {
        src.edge(pressed, core.now());
        core.run_ready();
    }

    FakeCore core;
    RecordingSink sink{core};
    FakeButton src;
    Tone tone;
    Chain chain;
    FakeSettings settings;
    FakeStandby standby;
    fr::ButtonService button{src, {}};
    fr::BuzzerService buzzer{tone, {}};
    fr::PixelsService strip{chain, settings, [] {
                                fr::cap::PixelsConfig c{};
                                c.count = 6;
                                return c;
                            }()};
    fr::SleepKey key{button, {.hold_ms = 5000, .wake_gpio = 7, .hold = 0x440}};
};

}  // namespace

TEST(sleep_key_held_sounds_darkens_and_sleeps_only_after_the_release)
{
    Rig r;
    REQUIRE(r.init());
    r.light();
    CHECK(r.chain.lit);
    r.edge(true);
    r.core.advance_ms(4999);
    CHECK_EQ(r.tone.notes, "");
    CHECK(r.chain.lit);
    r.core.advance_ms(2);
    CHECK(!r.chain.lit);
    r.core.advance_ms(10'000);
    CHECK_EQ(r.tone.notes, "1200 800");
    CHECK_EQ(r.standby.entered, 0);  // still down: the wake level
    r.edge(false);
    r.core.advance_ms(99);
    CHECK_EQ(r.standby.entered, 0);
    r.core.advance_ms(2);
    CHECK_EQ(r.standby.entered, 1);
    CHECK_EQ(r.standby.wake, 7);
    CHECK_EQ(r.standby.held, 0x440u);
    // The restart is the platform's: nothing more here, pressed or not.
    r.edge(true);
    r.core.advance_ms(20'000);
    CHECK_EQ(r.standby.entered, 1);
}

TEST(sleep_key_waits_for_its_notes_when_released_at_once)
{
    Rig r;
    REQUIRE(r.init());
    r.edge(true);
    r.core.advance_ms(5001);
    r.edge(false);
    r.core.advance_ms(200);
    CHECK_EQ(r.standby.entered, 0);  // 300 ms of notes
    r.core.advance_ms(200);
    CHECK_EQ(r.standby.entered, 1);
    CHECK_EQ(r.tone.notes, "1200 800");
}

TEST(sleep_key_an_early_release_does_nothing)
{
    Rig r;
    REQUIRE(r.init());
    for (int i = 0; i < 3; ++i) {
        r.edge(true);
        r.core.advance_ms(4900);
        r.edge(false);
        r.core.advance_ms(300);
    }
    r.core.advance_ms(10'000);
    CHECK_EQ(r.tone.notes, "");
    CHECK_EQ(r.standby.entered, 0);
}

TEST(sleep_key_a_press_while_it_settles_waits_for_that_release)
{
    Rig r;
    REQUIRE(r.init());
    r.edge(true);
    r.core.advance_ms(6000);
    r.edge(false);
    r.core.advance_ms(50);
    r.edge(true);
    r.core.advance_ms(3000);
    CHECK_EQ(r.standby.entered, 0);
    r.edge(false);
    r.core.advance_ms(150);
    CHECK_EQ(r.standby.entered, 1);
}

TEST(sleep_key_darkens_again_a_light_lit_meanwhile)
{
    Rig r;
    REQUIRE(r.init());
    r.edge(true);
    r.core.advance_ms(5001);
    r.light();
    CHECK(r.chain.lit);
    r.edge(false);
    r.core.advance_ms(500);
    CHECK_EQ(r.standby.entered, 1);
    CHECK(!r.chain.lit);
}

TEST(sleep_key_refuses_during_an_update_at_the_hold_and_at_the_sleep)
{
    Rig r;
    REQUIRE(r.init());
    r.light();
    r.standby.updating = true;
    r.edge(true);
    r.core.advance_ms(6000);
    r.edge(false);
    r.core.advance_ms(1000);
    CHECK_EQ(r.tone.notes, "300");
    CHECK(r.chain.lit);
    CHECK_EQ(r.standby.entered, 0);
    // One that starts between the hold and the release.
    r.standby.updating = false;
    r.edge(true);
    r.core.advance_ms(6000);
    r.standby.updating = true;
    r.edge(false);
    r.core.advance_ms(1000);
    CHECK_EQ(r.tone.notes, "300 1200 800 300");
    CHECK_EQ(r.standby.entered, 0);
    // And it works again after.
    r.standby.updating = false;
    r.edge(true);
    r.core.advance_ms(6000);
    r.edge(false);
    r.core.advance_ms(1000);
    CHECK_EQ(r.standby.entered, 1);
}

TEST(sleep_key_a_wake_sounds_and_the_waking_press_is_nobodys)
{
    Rig r;
    r.standby.woke = true;
    r.src.level = true;  // still down at the boot
    REQUIRE(r.init());
    r.core.advance_ms(8000);
    CHECK_EQ(r.tone.notes, "800 1200");
    r.edge(false);
    r.core.advance_ms(1000);
    CHECK_EQ(r.standby.entered, 0);
    for (const auto &e : r.sink.events()) {
        CHECK(e.port != 1 || (e.id != 1 && e.id != 3));  // no down, no click
    }
}

TEST(sleep_key_a_normal_boot_is_silent_and_needs_no_buzzer_or_light)
{
    Rig r;
    REQUIRE(r.init());
    r.core.advance_ms(2000);
    CHECK_EQ(r.tone.notes, "");

    FakeCore core;
    RecordingSink sink{core};
    FakeButton src;
    FakeStandby standby;
    fr::ButtonService button{src, {}};
    button.attach(1, "button", sink);
    fr::SleepKey key{button, {.hold_ms = 1000, .wake_gpio = 3}};
    REQUIRE(button.init(core));
    REQUIRE(key.init(core, standby));
    src.edge(true, core.now());
    core.run_ready();
    core.advance_ms(1500);
    src.edge(false, core.now());
    core.run_ready();
    core.advance_ms(200);
    CHECK_EQ(standby.entered, 1);
    CHECK_EQ(standby.wake, 3);
}
