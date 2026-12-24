// pcm5102a (design thumper-t1 D4; spec 07 §7.8): hal::AudioSink on a PCM5102A I2S DAC module in 3-wire mode: SCK tied
// to GND, so the DAC's PLL runs from BCLK. TI's PLL table (SLAS859C table 11) gives BCLK at 64 x rate for 16 kHz and 32
// or 64 x rate from 32 kHz up, and no entry for 8 kHz or 22.05 kHz: the channel is i2s_amp's with 32-bit slots (64 fs),
// and start() refuses 8000 and 22050. XSMT, when wired, is i2s_amp's shutdown pin: low (soft mute, a 104-sample ramp)
// from init and between plays, high while playing.
#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <span>

#include "fr/core/core.hpp"
#include "fr/drv/i2s_amp.hpp"
#include "fr/hal/audio.hpp"

namespace fr::drv {

class Pcm5102a final : public hal::AudioSink
{
public:
    // Field order and defaults follow driver.yaml `config:`; the generated fr_board fills it from the instance's bind.
    struct Config {
        uint8_t bclk = 0;
        uint8_t ws = 0;
        uint8_t dout = 0;
        int8_t xsmt = -1;  // -1: not wired (XSMT strapped high on the module)
        uint8_t port = 0;  // I2S controller
    };

    /** Rates the PCM5102A's PLL locks to from a 64 fs BCLK, of the framework's audio rates (hal::is_audio_rate). */
    static constexpr bool rate_locks(uint32_t hz) { return hz == 16000 || hz == 32000 || hz == 44100 || hz == 48000; }

    // Only stores the configuration: hardware is touched in init() (spec 03 §3.4).
    explicit Pcm5102a(const Config &cfg)
        : amp_(I2sAmp::Config{.bclk = static_cast<int8_t>(cfg.bclk),
                              .ws = static_cast<int8_t>(cfg.ws),
                              .dout = cfg.dout,
                              .sd = cfg.xsmt,
                              .port = cfg.port,
                              .share_with = 0,
                              .slot_bits = I2sAmp::SlotBits::b32})
    {
    }

    Status init(Core &core) override { return amp_.init(core); }
    Status start(uint32_t sample_hz) override;
    std::expected<size_t, Err> write(std::span<const int16_t> samples, uint32_t timeout_ms) override
    {
        return amp_.write(samples, timeout_ms);
    }
    Status stop(uint32_t timeout_ms) override { return amp_.stop(timeout_ms); }
    uint32_t sample_hz() const override { return amp_.sample_hz(); }
    uint32_t max_sample_hz() const override { return amp_.max_sample_hz(); }
    uint8_t bits() const override { return amp_.bits(); }
    uint32_t underruns() const override { return amp_.underruns(); }
    hal::Selftest selftest() override;

private:
    I2sAmp amp_;
};

}  // namespace fr::drv
