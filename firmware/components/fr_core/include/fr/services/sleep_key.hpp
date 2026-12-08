// A key that puts the node to sleep (design sleep-key-s1): no capability, a listener on an fr.button. Host-buildable.
#pragma once

#include <cstdint>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/standby.hpp"
#include "fr/services/button_service.hpp"
#include "fr/services/buzzer_service.hpp"
#include "fr/services/pixels_service.hpp"

namespace fr {

/**
 * The button held for hold_ms: two falling notes and the light goes off. Then it waits for the release (the wake is the
 * button's low level, so sleeping while it is down would wake the node at once), kSettleUs of rest and the notes' end
 * (kSoundMaxUs at most), and enters standby. A press meanwhile starts the wait for the release again.
 *
 * Not while a firmware update runs or is unconfirmed: one low note instead, checked at the hold and again at the sleep.
 * After a wake: one rising note. A button held through the boot sends no `down`, so it neither presses nor counts.
 */
class SleepKey final : private ButtonListener
{
public:
    struct Config {
        uint32_t hold_ms = 5000;
        int wake_gpio = -1;  // the button's pin, low when pressed
        uint64_t hold = 0;   // pins kept at their level while asleep
    };

    SleepKey(ButtonService &button, const Config &cfg) : button_(button), cfg_(cfg) {}

    void bind_buzzer(BuzzerService &b) { buzzer_ = &b; }
    void bind_light(PixelsService &l) { light_ = &l; }
    /** After the button's, the buzzer's and the light's. Err::failed with no timer. */
    Status init(Core &core, hal::Standby &standby);

    static constexpr TimeUs kSettleUs = 100'000;
    static constexpr TimeUs kSoundMaxUs = 2'000'000;
    static constexpr uint32_t kPollUs = 50'000;

private:
    enum class State : uint8_t { idle, holding, release, settle, asleep };

    void on_button_down(TimeUs at) override;
    void on_button_up(uint32_t held_ms, TimeUs at) override;
    void on_button_click(uint8_t, TimeUs) override {}
    void on_timer();
    void refuse();
    void light_off();
    void melody(uint16_t a_hz, uint16_t b_hz);

    ButtonService &button_;
    Config cfg_;
    BuzzerService *buzzer_ = nullptr;
    PixelsService *light_ = nullptr;
    hal::Standby *standby_ = nullptr;
    Core *core_ = nullptr;
    Timer *timer_ = nullptr;
    State state_ = State::idle;
    TimeUs released_at_ = 0;
};

}  // namespace fr
