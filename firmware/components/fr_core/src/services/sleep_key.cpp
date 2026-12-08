#include "fr/services/sleep_key.hpp"

namespace fr {

Status SleepKey::init(Core &core, hal::Standby &standby)
{
    core_ = &core;
    standby_ = &standby;
    timer_ = core.timer([this] { on_timer(); });
    if (timer_ == nullptr) {
        return std::unexpected(Err::failed);
    }
    button_.set_listener(this);
    if (standby.woken()) {
        melody(800, 1200);
    }
    return {};
}

void SleepKey::on_button_down(TimeUs)
{
    switch (state_) {
    case State::idle:
        state_ = State::holding;
        timer_->start(cfg_.hold_ms * 1000);
        break;
    case State::settle:
        timer_->stop();
        state_ = State::release;
        break;
    default:
        break;
    }
}

void SleepKey::on_button_up(uint32_t, TimeUs)
{
    switch (state_) {
    case State::holding:
        timer_->stop();
        state_ = State::idle;
        break;
    case State::release:
        state_ = State::settle;
        released_at_ = core_->now();
        timer_->start(static_cast<uint32_t>(kSettleUs));
        break;
    default:
        break;
    }
}

void SleepKey::on_timer()
{
    if (state_ == State::holding) {
        if (standby_->busy()) {
            refuse();
            return;
        }
        state_ = State::release;
        light_off();
        melody(1200, 800);
        return;
    }
    if (state_ != State::settle) {
        return;
    }
    if (buzzer_ != nullptr && buzzer_->playing() && core_->now() - released_at_ < kSoundMaxUs) {
        timer_->start(kPollUs);
        return;
    }
    if (standby_->busy()) {
        refuse();
        return;
    }
    if (buzzer_ != nullptr) {
        (void)buzzer_->stop();
    }
    light_off();  // again: a command may have lit it meanwhile, and a WS2812 keeps its colour
    state_ = State::asleep;
    standby_->enter(cfg_.wake_gpio, cfg_.hold);
}

void SleepKey::refuse()
{
    state_ = State::idle;
    if (buzzer_ != nullptr) {
        (void)buzzer_->tone_local({.freq_hz = 300, .ms = 300});
    }
}

void SleepKey::light_off()
{
    if (light_ != nullptr) {
        cap::PixelsSetArgs a;
        a.has_on = true;
        a.on = false;
        (void)light_->set(a);
    }
}

void SleepKey::melody(uint16_t a_hz, uint16_t b_hz)
{
    if (buzzer_ == nullptr) {
        return;
    }
    cap::BuzzerMelodyArgs m;
    m.freq_hz = {a_hz, b_hz};
    m.ms = {150, 150};
    (void)buzzer_->melody_local(m);
}

}  // namespace fr
