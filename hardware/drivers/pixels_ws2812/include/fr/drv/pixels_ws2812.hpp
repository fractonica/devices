// pixels_ws2812 (design pixels-p1 D9): hal::PixelOutput on a chain of WS2812s, driven by espressif/led_strip on an RMT
// TX channel. Frames only: features().effects is false, so PixelsService renders the effects and sends each frame.
#pragma once

#include <cstdint>

#include "fr/core/core.hpp"
#include "fr/hal/pixels.hpp"

struct led_strip_t;  // led_strip_handle_t; its headers stay private to this component

namespace fr::drv {

class PixelsWs2812 final : public hal::PixelOutput
{
public:
    // Field order and defaults follow driver.yaml `config:`; the generated fr_board fills it from the profile's bind.
    struct Config {
        uint8_t gpio = 0;
        uint16_t max_count = 64;
    };

    // Only stores the configuration: hardware is touched in init() (spec 03 §3.4).
    explicit PixelsWs2812(const Config &cfg) : cfg_(cfg) {}

    Status init(Core &core) override;
    hal::PixelFeatures features() const override { return {.max_count = cfg_.max_count, .effects = false}; }
    Status configure(uint16_t count, hal::PixelOrder order) override;
    Status show(std::span<const hal::Rgb> pixels, uint8_t brightness) override;
    Status play(const hal::PixelEffect &, uint8_t) override { return std::unexpected(Err::unsupported); }
    hal::Selftest selftest() override;

private:
    Status open(hal::PixelOrder order);
    Status dark();

    Config cfg_;
    led_strip_t *strip_ = nullptr;
    hal::PixelOrder order_ = hal::PixelOrder::grb;
    uint16_t count_ = 1;
};

}  // namespace fr::drv
