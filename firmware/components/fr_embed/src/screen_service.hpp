// fr.display for a screen that belongs to the program around the node (design screen-s1 D2; schema fr.display 1.5, traits
// `page` and `lent`): `show` and `set_brightness` go to the program, which has the hub's page draw what is asked. None of
// the drawing commands: there is no frame here to draw into.
#pragma once

#include <algorithm>
#include <expected>
#include <string>
#include <string_view>

#include "display.hpp"  // generated fr::cap::Display
#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "host_sources.hpp"

namespace fr::embed {

/** One boot's service on the program's screen. All of it on the node's thread. */
class ScreenService final : public cap::Display
{
public:
    explicit ScreenService(HostScreen &screen)
        : screen_(screen), access_(static_cast<cap::DisplayAccess>(screen.switches.access.load())), showing_(screen.showing())
    {
    }

    Status init(Core &) { return {}; }

    /** What the program changed since the last turn. */
    void turn(bool access)
    {
        if (access) {
            const auto now = static_cast<cap::DisplayAccess>(screen_.switches.access.load());
            if (now != access_) {
                access_ = now;
                report_access(access_);
            }
        }
        const HostScreen::Showing now = screen_.showing();
        const bool other = now.what != showing_.what, words = now.words != showing_.words;
        showing_ = now;
        if (other) {
            report_showing(showing());
        }
        if (words) {
            report_shown(shown());
        }
        for (const HostScreen::Answer &a : screen_.take_answers()) {  // last: whoever hears `up` finds it in `showing`
            emit_showed({.ref = a.ref, .how = static_cast<cap::DisplayShowHow>(a.how)});
        }
    }

    Status show(const cap::DisplayShowArgs &args) override
    {
        if (auto st = may_use(); !st) {
            return st;
        }
        if (!whole(args)) {
            return std::unexpected(Err::invalid_args);
        }
        if (!screen_.on_show) {
            return std::unexpected(Err::unsupported);
        }
        const std::string text(args.text), emoji(args.emoji);
        screen_.on_show({
            .ref = args.ref,
            .what = static_cast<fr_node_show_what>(args.what),
            .text = text.c_str(),
            .color = args.color & 0xFFFFFF,
            .emoji = emoji.c_str(),
            .for_ms = args.for_ms,
            .show_id = args.show_id,
        });
        return {};  // it was taken; `showed` says the rest
    }
    /** A person's screen is never quite dark: 0 is the least it can. */
    Status set_brightness(const cap::DisplaySetBrightnessArgs &args) override
    {
        if (auto st = may_use(); !st) {
            return st;
        }
        const uint8_t level = std::max<uint8_t>(args.level, 1);
        if (level != screen_.brightness) {
            screen_.brightness = level;
            report_brightness(level);
        }
        if (screen_.on_brightness) {
            screen_.on_brightness(level);  // the same one too: the first 255 is a change to a phone the person had dimmed
        }
        return {};
    }

    Status clear(const cap::DisplayClearArgs &) override { return no(); }
    Status text(const cap::DisplayTextArgs &) override { return no(); }
    Status fill_rect(const cap::DisplayFillRectArgs &) override { return no(); }
    std::expected<cap::DisplayUiLoadResult, Err> ui_load(const cap::DisplayUiLoadArgs &) override { return no(); }
    Status ui_set(const cap::DisplayUiSetArgs &) override { return no(); }
    Status bitmap(const cap::DisplayBitmapArgs &) override { return no(); }
    std::expected<cap::DisplayRefreshResult, Err> refresh(const cap::DisplayRefreshArgs &) override { return no(); }
    Status hold(const cap::DisplayHoldArgs &) override { return no(); }
#if FR_TEST_HOOKS
    std::expected<cap::DisplaySnapshotResult, Err> snapshot() override { return no(); }
    std::expected<cap::DisplaySnapshotReadResult, Err> snapshot_read(const cap::DisplaySnapshotReadArgs &) override { return no(); }
#endif

    uint8_t brightness() const override { return screen_.brightness; }
    uint8_t partials() const override { return 0; }
    uint32_t shown_crc() const override { return 0; }
    uint16_t refresh_ms() const override { return 0; }
    cap::DisplayShow showing() const override { return static_cast<cap::DisplayShow>(showing_.what); }
    std::string_view shown() const override { return showing_.words; }
    cap::DisplayAccess access() const override { return access_; }
    /** rgb565, as a browser says it: a client that has only 1-bit pictures for a mono panel must not take it for one. */
    cap::DisplayTraits traits() const override
    {
        return {.width = screen_.width, .height = screen_.height, .color = cap::DisplayColorFormat::rgb565, .page = true, .lent = true};
    }

private:
    static std::unexpected<Err> no() { return std::unexpected(Err::unsupported); }
    /** The switch as it is now, not as it was reported last. */
    Status may_use() const
    {
        switch (screen_.switches.access.load(std::memory_order_acquire)) {
        case hal::Access::open:
            break;
        case hal::Access::off:
            return std::unexpected(Err::unsupported);
        case hal::Access::taken:
            return std::unexpected(Err::busy);
        }
        return {};
    }
    /** Whether it says what to show: the words, the address, or the number to fetch it by. */
    static bool whole(const cap::DisplayShowArgs &a)
    {
        switch (a.what) {
        case cap::DisplayShow::clock:
        case cap::DisplayShow::widget:  // 0 takes it away
            return true;
        case cap::DisplayShow::text:
            return !a.text.empty() || !a.emoji.empty();
        case cap::DisplayShow::page:
            return a.show_id != 0 || !a.text.empty();
        case cap::DisplayShow::image:
        case cap::DisplayShow::video:
        case cap::DisplayShow::sound:
        case cap::DisplayShow::view:
            return a.show_id != 0;
        case cap::DisplayShow::drawing:
            break;
        }
        return false;
    }

    HostScreen &screen_;
    // As reported last.
    cap::DisplayAccess access_;
    HostScreen::Showing showing_;
};

}  // namespace fr::embed
