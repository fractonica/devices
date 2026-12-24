// L2 pixels service (design pixels-p1): fr.pixels over any hal::PixelOutput, the chain's settings kept in
// hal::Settings. Host-buildable.
#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <memory>
#include <new>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/pixels.hpp"
#include "fr/hal/settings.hpp"
#include "pixels.hpp"  // generated fr::cap::Pixels

namespace fr {

/**
 * The steady picture (a buffer of the chain's colours) and one effect at a time, on the core task.
 *
 * `set` paints the whole chain one colour; `fill`, `pixels` and `bitmap` change the buffer; each shows it and ends an
 * effect. `on` false shows the chain dark without forgetting the buffer. `play` hands the effect to the driver when it
 * runs effects itself (the UNO Q's STM32), else renders it here every 20 ms (pixel_effects.hpp, the same frames) and
 * shows each frame; with a count it ends after count x period_ms and emits effect_done; a new play replaces the effect
 * without an effect_done. The chain's count, order and layout are kept under keys of this port ("pxc.p<port>",
 * "pxl.p<port>"); the brightness is not (config brightness at boot).
 *
 * The buffers are made once, in init, for the LEDs the driver can have (max_count), not for the schema's 1024: those
 * took 7 KB of every board with a chain, and on the ESP32-CAM that was the RAM Wi-Fi sends its frames from.
 */
class PixelsService final : public cap::Pixels
{
public:
    /** The most LEDs a chain can have here (the schema's range); the driver's max_count may be lower. */
    static constexpr uint16_t kMaxPixels = 1024;

    PixelsService(hal::PixelOutput &out, hal::Settings &settings, const cap::PixelsConfig &cfg);

    /** After attach (the keys use the port). */
    Status init(Core &core);
    hal::Selftest selftest();

    Status configure(const cap::PixelsConfigureArgs &args) override;
    Status set(const cap::PixelsSetArgs &args) override;
    Status fill(const cap::PixelsFillArgs &args) override;
    Status pixels(const cap::PixelsPixelsArgs &args) override;
    Status bitmap(const cap::PixelsBitmapArgs &args) override;
    Status play(const cap::PixelsPlayArgs &args) override;
    Status stop() override;

    bool on() const override { return on_; }
    uint8_t brightness() const override { return brightness_; }
    uint32_t color() const override { return color_; }
    cap::PixelsEffect effect() const override { return effect_; }
    uint16_t count() const override { return chain_.count; }
    cap::PixelsColorOrder order() const override { return chain_.order; }
    cap::PixelsLayout layout() const override { return chain_.layout; }
    uint16_t width() const override { return chain_.width; }
    uint16_t height() const override { return chain_.height; }
    cap::PixelsOrigin origin() const override { return chain_.origin; }
    cap::PixelsTraits traits() const override { return {.max_count = features_.max_count}; }

    /** The chain index of (x, y) on the matrix (x across, y down, from the origin corner); public for the tests. */
    uint16_t index_of(uint16_t x, uint16_t y) const;

private:
    /** The colours of `size` LEDs, and for an effect rendered here its frame and levels. Made at boot, never again. */
    struct Buffers {
        std::unique_ptr<hal::Rgb[]> frame;
        std::unique_ptr<hal::Rgb[]> fx_frame;
        std::unique_ptr<uint8_t[]> fx_level;
        uint16_t size = 0;

        bool make(uint16_t n, bool effects_here)
        {
            frame.reset(new (std::nothrow) hal::Rgb[n]{});
            if (effects_here) {
                fx_frame.reset(new (std::nothrow) hal::Rgb[n]{});
                fx_level.reset(new (std::nothrow) uint8_t[n]{});
            }
            size = frame != nullptr && (!effects_here || (fx_frame != nullptr && fx_level != nullptr)) ? n : 0;
            return size != 0;
        }
    };

    struct Chain {
        uint16_t count = 1;
        cap::PixelsColorOrder order = cap::PixelsColorOrder::grb;
        cap::PixelsLayout layout = cap::PixelsLayout::strip;
        uint16_t width = 0;
        uint16_t height = 0;
        cap::PixelsOrigin origin = cap::PixelsOrigin::top_left;

        bool operator==(const Chain &) const = default;
    };

    bool chain_ok(const Chain &c) const;
    void load();
    Status store();
    Status apply_chain();
    /** Ends an effect (no effect_done) and shows the steady picture. */
    Status show_steady();
    void end_effect();
    void on_cycle();
    /** One frame of an effect rendered here (a driver without effects). */
    void on_frame();
    void report_chain(const Chain &before);

    hal::PixelOutput &out_;
    hal::Settings &settings_;
    cap::PixelsConfig cfg_;
    hal::PixelFeatures features_;
    Core *core_ = nullptr;
    Timer *timer_ = nullptr;
    Timer *frame_timer_ = nullptr;
    std::array<char, hal::Settings::kKeyMax + 1> key_chain_{};
    std::array<char, hal::Settings::kKeyMax + 1> key_layout_{};

    Chain chain_;
    bool on_ = true;
    uint8_t brightness_ = 64;
    uint32_t color_ = 0;
    Buffers buf_;

    cap::PixelsEffect effect_ = cap::PixelsEffect::none;
    uint16_t cycles_left_ = 0;  // 0: until stopped
    uint32_t period_us_ = 0;

    // An effect rendered here: its parameters, when it started and its dice (its frame and levels are in buf_).
    hal::PixelEffect fx_{};
    TimeUs fx_started_ = 0;
    uint32_t fx_rng_ = 0;
};

}  // namespace fr
