// L2 keyboard service (design terminal-t1 D10): fr.keys over any hal::KeysSource. Host-buildable.
#pragma once

#include <array>
#include <cstdint>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/keys.hpp"
#include "keys.hpp"  // generated fr::cap::Keys

namespace fr {

/**
 * Debounce and numbering, on the core task.
 *
 * Each key is debounced on its own and without delay: its first edge is reported at once, then debounce_ms passes in
 * which that key is left alone, and at the end the newest scan is compared again. So a bounce is swallowed, and a key
 * let go inside the window still gets its `up`, even if the driver has nothing new to say.
 *
 * A switch without a number (config `map` 255, or past the end of a map that is given) is ignored. A key held through
 * boot counts in `held` and gets its `up`, never a `down`.
 */
class KeysService final : public cap::Keys, private hal::KeysSink
{
public:
    /** config `map`: no switch at this position. */
    static constexpr uint8_t kNoKey = 0xFF;

    KeysService(hal::KeysSource &src, const cap::KeysConfig &cfg);

    Status init(Core &core);
    hal::Selftest selftest() { return src_.selftest(); }

#if FR_TEST_HOOKS
    Status inject(const cap::KeysInjectArgs &args) override;
#endif
    uint8_t held() const override { return held_; }
    cap::KeysTraits traits() const override { return traits_; }

private:
    void on_keys(uint64_t closed, TimeUs at) override;
    /** Reports what differs from the newest scan and is not locked out; the timer comes back for the rest. */
    void settle(TimeUs at);
    void change(uint8_t position, bool down, TimeUs at);
    /** The number of the switch at `position`, kNoKey without one. */
    uint8_t number(uint8_t position) const;

    hal::KeysSource &src_;
    cap::KeysConfig cfg_;
    cap::KeysTraits traits_;
    Core *core_ = nullptr;
    Timer *lockout_ = nullptr;

    uint8_t positions_ = 0;  // rows x columns
    uint64_t known_ = 0;     // positions that have a number
    uint64_t closed_ = 0;    // the newest scan
    uint64_t down_ = 0;      // reported as down
    uint8_t held_ = 0;
    uint64_t injected_ = 0;  // held down by inject, beside the switches
    bool started_ = false;   // the first scan only says what is held already
    std::array<TimeUs, hal::kMaxSwitches> changed_{};  // when each position last changed, in the scans' time
};

}  // namespace fr
