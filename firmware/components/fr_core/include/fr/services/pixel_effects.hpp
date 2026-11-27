// fr.pixels' effects (design pixels-p1 D4, D5, D9) for a driver that does not run them itself: the same effects, with
// the same integer maths and the same frames, as the UNO Q's STM32 engine (hosts: link/proto/src/effects.rs). Both are
// tested against the same frames (services_pixels_test.cpp here, effects.rs's tests there). No allocation.
#pragma once

#include <array>
#include <cstdint>
#include <span>

#include "fr/hal/light.hpp"
#include "fr/hal/pixels.hpp"

namespace fr::pixels {

inline constexpr uint8_t kSolid = 1;
inline constexpr uint8_t kBreathe = 2;
inline constexpr uint8_t kRainbow = 3;
inline constexpr uint8_t kRainbowChase = 4;
inline constexpr uint8_t kWipe = 5;
inline constexpr uint8_t kTheater = 6;
inline constexpr uint8_t kComet = 7;
inline constexpr uint8_t kScanner = 8;
inline constexpr uint8_t kTwinkle = 9;
inline constexpr uint8_t kFire = 10;
inline constexpr uint8_t kGradient = 11;
inline constexpr uint8_t kTest = 12;

/** A colour scaled by `level` (0-255), rounded. */
hal::Rgb scale(hal::Rgb c, uint8_t level);
/** `a` to `b` by `t` (0-255). */
hal::Rgb mix(hal::Rgb a, hal::Rgb b, uint8_t t);
/** A hue (0-255 round the wheel) at full colour. */
hal::Rgb wheel(uint8_t h);

/**
 * Fills `out` (the chain, first LED first) with `e` at `t_ms` since it started; `level` and `rng` must stay the same
 * object across the frames of one effect (at least out.size() levels). Brightness is applied by the caller.
 */
void render(const hal::PixelEffect &e, uint32_t t_ms, std::span<hal::Rgb> out, std::span<uint8_t> level, uint32_t &rng);

}  // namespace fr::pixels
