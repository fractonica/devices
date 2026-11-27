// L1 pixel-chain contract (design pixels-p1 D2-D4): a driver shows a still picture or runs an effect on a chain of
// addressable LEDs; PixelsService owns the state, the layout and what is kept across reboots.
#pragma once

#include <cstdint>
#include <span>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/light.hpp"
#include "fr/hal/selftest.hpp"

namespace fr::hal {

/** The order the chain's LEDs take their colour bytes in (the wire order, not the picture's). */
enum class PixelOrder : uint8_t { grb = 0, rgb = 1 };

struct PixelFeatures {
    /** The most LEDs the driver can drive. */
    uint16_t max_count = 0;
    /** The driver runs effects itself (play); else PixelsService refuses them (Err::unsupported). */
    bool effects = false;
};

/** One effect as fr.pixels.play gives it; `effect` is the fr.pixels Effect value (1 solid .. 12 test). */
struct PixelEffect {
    uint8_t effect = 0;
    Rgb color{0, 0, 0};
    Rgb color2{0, 0, 0};
    uint16_t period_ms = 2000;
    uint8_t size = 4;
    uint8_t density = 20;
    bool reverse = false;

    bool operator==(const PixelEffect &) const = default;
};

/** WS2812 on the UNO Q's STM32 (through qonu-link), RMT on an ESP32 (round 2)... */
class PixelOutput
{
public:
    virtual Status init(Core &core) = 0;
    virtual PixelFeatures features() const = 0;
    /** The chain's length (1..max_count) and colour order; what showed is undefined until the next show or play. */
    virtual Status configure(uint16_t count, PixelOrder order) = 0;
    /** A still picture, one colour per LED from the first, scaled by `brightness` (0-255); ends an effect. */
    virtual Status show(std::span<const Rgb> pixels, uint8_t brightness) = 0;
    /** Starts `e` (it runs until the next show or play); only when features().effects. */
    virtual Status play(const PixelEffect &e, uint8_t brightness) = 0;
    /** Drive and read back where the hardware allows it. */
    virtual Selftest selftest() = 0;

protected:
    ~PixelOutput() = default;
};

}  // namespace fr::hal
