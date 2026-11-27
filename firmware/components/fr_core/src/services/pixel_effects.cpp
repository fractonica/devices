// fr:realtime
#include "fr/services/pixel_effects.hpp"

#include <algorithm>
#include <cstdlib>

namespace fr::pixels {
namespace {

uint32_t next(uint32_t &x)
{
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return x;
}

uint8_t u8(uint32_t v)
{
    return static_cast<uint8_t>(v);
}

}  // namespace

hal::Rgb scale(hal::Rgb c, uint8_t level)
{
    auto s = [level](uint8_t v) { return u8((static_cast<uint32_t>(v) * level + 127) / 255); };
    return {s(c.r), s(c.g), s(c.b)};
}

hal::Rgb mix(hal::Rgb a, hal::Rgb b, uint8_t t)
{
    auto m = [t](uint8_t x, uint8_t y) { return u8((static_cast<uint32_t>(x) * (255u - t) + static_cast<uint32_t>(y) * t + 127) / 255); };
    return {m(a.r, b.r), m(a.g, b.g), m(a.b, b.b)};
}

hal::Rgb wheel(uint8_t h)
{
    const uint8_t seg = h / 85;
    const auto f = u8((h % 85) * 3);
    switch (seg) {
    case 0:
        return {u8(255 - f), f, 0};
    case 1:
        return {0, u8(255 - f), f};
    default:
        return {f, 0, u8(255 - f)};
    }
}

void render(const hal::PixelEffect &e, uint32_t t_ms, std::span<hal::Rgb> out, std::span<uint8_t> level, uint32_t &rng)
{
    const size_t n = std::min(out.size(), level.size());
    if (n == 0) {
        return;
    }
    const uint32_t period = std::max<uint32_t>(e.period_ms, 1);
    const uint32_t phase = t_ms % period;
    const auto p8 = u8(phase * 256 / period);
    auto at = [&](size_t i) { return e.reverse ? n - 1 - i : i; };
    switch (e.effect) {
    case kBreathe: {
        const uint32_t tri = p8 < 128 ? p8 * 2u : (255u - p8) * 2u;
        std::fill_n(out.begin(), n, scale(e.color, u8(tri * tri / 255)));
        break;
    }
    case kRainbow:
        std::fill_n(out.begin(), n, wheel(p8));
        break;
    case kRainbowChase:
        for (size_t i = 0; i < n; ++i) {
            out[at(i)] = wheel(u8(u8(i * 256 / n) + p8));
        }
        break;
    case kWipe: {
        const size_t lit = std::min(static_cast<size_t>(static_cast<uint64_t>(phase) * n / period) + 1, n);
        for (size_t i = 0; i < n; ++i) {
            out[at(i)] = i < lit ? e.color : e.color2;
        }
        break;
    }
    case kTheater: {
        const size_t step = phase * 3 / period;
        for (size_t i = 0; i < n; ++i) {
            out[at(i)] = (i + step) % 3 == 0 ? e.color : e.color2;
        }
        break;
    }
    case kComet: {
        const size_t head = static_cast<size_t>(static_cast<uint64_t>(phase) * n / period);
        const size_t size = std::max<size_t>(e.size, 1);
        for (size_t i = 0; i < n; ++i) {
            const size_t behind = (head + n - i) % n;
            out[at(i)] = behind < size ? scale(e.color, u8(255 * (size - behind) / size)) : e.color2;
        }
        break;
    }
    case kScanner: {
        const size_t span = n > 1 ? 2 * (n - 1) : 1;
        const size_t s = static_cast<size_t>(static_cast<uint64_t>(phase) * span / period);
        const size_t head = s < n ? s : span - s;
        const size_t size = std::max<size_t>(e.size, 1);
        for (size_t i = 0; i < n; ++i) {
            const size_t d = head > i ? head - i : i - head;
            out[at(i)] = d < size ? scale(e.color, u8(255 * (size - d) / size)) : e.color2;
        }
        break;
    }
    case kTwinkle: {
        const uint32_t frames = std::max<uint32_t>(period / 20, 1);
        for (size_t i = 0; i < n; ++i) {
            const uint8_t l = level[i];
            level[i] = u8(l > l / 8 + 1 ? l - (l / 8 + 1) : 0);
            if (next(rng) % (100 * frames) < e.density) {
                level[i] = 255;
            }
            out[i] = mix(e.color2, e.color, level[i]);
        }
        break;
    }
    case kFire:
        for (size_t i = 0; i < n; ++i) {
            const auto target = u8(120 + next(rng) % 136);
            level[i] = u8((static_cast<uint32_t>(level[i]) * 3 + target) / 4);
            const uint8_t heat = level[i];
            out[i] = heat < 170 ? hal::Rgb{u8(std::min<uint32_t>(heat + heat / 2, 255)), u8(heat / 8), 0}
                                : hal::Rgb{255, u8((heat - 170) * 2), u8((heat - 170) / 4)};
        }
        break;
    case kGradient:
        for (size_t i = 0; i < n; ++i) {
            out[at(i)] = mix(e.color, e.color2, n > 1 ? u8(i * 255 / (n - 1)) : 0);
        }
        break;
    case kTest: {
        static constexpr hal::Rgb kSteps[4] = {{255, 0, 0}, {0, 255, 0}, {0, 0, 255}, {255, 255, 255}};
        std::fill_n(out.begin(), n, kSteps[p8 / 64]);
        out[0] = {255, 255, 255};
        break;
    }
    default:  // solid, and a value this build does not know: the main colour
        std::fill_n(out.begin(), n, e.color);
        break;
    }
}

}  // namespace fr::pixels
