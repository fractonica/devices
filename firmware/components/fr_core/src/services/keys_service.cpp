// fr:realtime
#include "fr/services/keys_service.hpp"

#include <algorithm>
#include <bit>

namespace fr {
namespace {

constexpr uint64_t bit(uint8_t position)
{
    return uint64_t{1} << position;
}

}  // namespace

KeysService::KeysService(hal::KeysSource &src, const cap::KeysConfig &cfg) : src_(src), cfg_(cfg)
{
    const unsigned n = static_cast<unsigned>(src_.rows()) * src_.columns();
    positions_ = n <= hal::kMaxSwitches ? static_cast<uint8_t>(n) : 0;
    for (uint8_t p = 0; p < positions_; ++p) {
        if (number(p) != kNoKey) {
            known_ |= bit(p);
        }
    }
    traits_.keys = static_cast<uint8_t>(std::popcount(known_));
    changed_.fill(INT64_MIN / 2);  // long ago: nothing is locked out at the start
}

Status KeysService::init(Core &core)
{
    if (positions_ == 0) {
        return std::unexpected(Err::invalid_args);
    }
    core_ = &core;
    lockout_ = core.timer([this] { settle(core_->now()); });
    if (lockout_ == nullptr) {
        return std::unexpected(Err::failed);
    }
    return src_.init(core, *this);
}

uint8_t KeysService::number(uint8_t position) const
{
    if (cfg_.map.size() == 0) {
        return position;
    }
    return position < cfg_.map.size() ? cfg_.map[position] : kNoKey;
}

void KeysService::on_keys(uint64_t closed, TimeUs at)
{
    closed_ = closed & known_;
    if (!started_) {
        started_ = true;
        const uint64_t held = closed_ & ~down_;
        down_ |= held;
        for (uint8_t p = 0; p < positions_; ++p) {
            if ((held & bit(p)) != 0) {
                changed_[p] = at;
            }
        }
        if (held != 0) {
            held_ = static_cast<uint8_t>(std::popcount(down_));
            report_held(held_, at);
        }
    }
    settle(at);
}

void KeysService::settle(TimeUs at)
{
    const uint64_t want = closed_ | injected_;
    const TimeUs window = static_cast<TimeUs>(cfg_.debounce_ms) * 1000;
    TimeUs wait = INT64_MAX;
    for (uint64_t left = want ^ down_; left != 0; left &= left - 1) {
        const auto p = static_cast<uint8_t>(std::countr_zero(left));
        const TimeUs age = at - changed_[p];
        if (age >= window) {
            change(p, (want & bit(p)) != 0, at);
        } else {
            wait = std::min(wait, window - age);
        }
    }
    if (wait != INT64_MAX) {
        lockout_->start(static_cast<uint32_t>(wait));
    } else {
        lockout_->stop();
    }
}

void KeysService::change(uint8_t position, bool down, TimeUs at)
{
    const uint8_t key = number(position);
    const TimeUs since = changed_[position];
    changed_[position] = at;
    down_ ^= bit(position);
    held_ = static_cast<uint8_t>(std::popcount(down_));
    if (down) {
        emit_down({.key = key}, at);
    } else {
        emit_up({.key = key, .held_ms = static_cast<uint32_t>(std::max<TimeUs>(at - since, 0) / 1000)}, at);
    }
    report_held(held_, at);
}

#if FR_TEST_HOOKS
Status KeysService::inject(const cap::KeysInjectArgs &args)
{
    uint8_t p = 0;
    while (p < positions_ && ((known_ & bit(p)) == 0 || number(p) != args.key)) {
        ++p;
    }
    if (p == positions_) {
        return std::unexpected(Err::invalid_args);
    }
    using A = cap::KeysKeyAction;
    if (args.action == A::release) {
        if ((injected_ & bit(p)) == 0) {
            return std::unexpected(Err::busy);
        }
        injected_ &= ~bit(p);
        settle(core_->now());
        return {};
    }
    if (((down_ | injected_) & bit(p)) != 0) {
        return std::unexpected(Err::busy);
    }
    injected_ |= bit(p);
    settle(core_->now());
    if (args.action == A::tap) {
        // Let go at once. Past the lockout the key comes up by itself, as after the shortest real tap; a tap that found
        // the key still locked out from its last edge has not gone down yet, and must not be lost.
        if ((down_ & bit(p)) == 0) {
            injected_ &= ~bit(p);
            return std::unexpected(Err::busy);
        }
        injected_ &= ~bit(p);
        settle(core_->now());
    }
    return {};
}
#endif

}  // namespace fr
