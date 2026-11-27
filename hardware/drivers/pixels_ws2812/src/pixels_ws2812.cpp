// fr:realtime
#include "fr/drv/pixels_ws2812.hpp"

#include "driver/gpio.h"
#include "led_strip.h"

namespace fr::drv {

namespace {

// 10 MHz gives 0.1 us ticks, fine enough for the WS2812 bit timings (led_strip's own default).
constexpr uint32_t kRmtResolutionHz = 10 * 1000 * 1000;

uint32_t scale(uint8_t c, uint8_t brightness)
{
    return (static_cast<uint32_t>(c) * brightness + 127) / 255;
}

}  // namespace

Status PixelsWs2812::open(hal::PixelOrder order)
{
    if (strip_ != nullptr) {
        led_strip_del(strip_);
        strip_ = nullptr;
    }
    led_strip_config_t strip = {};
    strip.strip_gpio_num = cfg_.gpio;
    strip.max_leds = cfg_.max_count;
    strip.led_model = LED_MODEL_WS2812;
    strip.color_component_format =
        order == hal::PixelOrder::grb ? LED_STRIP_COLOR_COMPONENT_FMT_GRB : LED_STRIP_COLOR_COMPONENT_FMT_RGB;
    led_strip_rmt_config_t rmt = {};
    rmt.clk_src = RMT_CLK_SRC_DEFAULT;
    rmt.resolution_hz = kRmtResolutionHz;
    // led_strip allocates its channel and pixel buffer here: at boot, and again only when configure changes the colour
    // order (a person's command, never the frame path).
    if (led_strip_new_rmt_device(&strip, &rmt, &strip_) != ESP_OK) {
        strip_ = nullptr;
        return std::unexpected(Err::failed);
    }
    order_ = order;
    return {};
}

Status PixelsWs2812::init(Core &)
{
    if (!GPIO_IS_VALID_OUTPUT_GPIO(cfg_.gpio) || cfg_.max_count == 0) {
        return std::unexpected(Err::invalid_args);
    }
    if (auto st = open(order_); !st) {
        return st;
    }
    // WS2812s can power up showing stale or random colours; start dark.
    return dark();
}

Status PixelsWs2812::dark()
{
    // led_strip_clear writes zeros to every pixel and refreshes.
    if (led_strip_clear(strip_) != ESP_OK) {
        return std::unexpected(Err::failed);
    }
    return {};
}

Status PixelsWs2812::configure(uint16_t count, hal::PixelOrder order)
{
    if (count == 0 || count > cfg_.max_count) {
        return std::unexpected(Err::invalid_args);
    }
    if (strip_ == nullptr || order != order_) {
        if (auto st = open(order); !st) {
            return st;
        }
    }
    count_ = count;
    return dark();
}

Status PixelsWs2812::show(std::span<const hal::Rgb> pixels, uint8_t brightness)
{
    if (strip_ == nullptr) {
        return std::unexpected(Err::failed);
    }
    // Every pixel of the buffer is sent (led_strip sends max_leds): those past the chain stay dark. A refresh of 64
    // pixels takes about 2 ms (30 us a pixel and the reset).
    for (uint32_t i = 0; i < cfg_.max_count; ++i) {
        const hal::Rgb c = i < pixels.size() && i < count_ ? pixels[i] : hal::Rgb{0, 0, 0};
        if (led_strip_set_pixel(strip_, i, scale(c.r, brightness), scale(c.g, brightness), scale(c.b, brightness)) != ESP_OK) {
            return std::unexpected(Err::failed);
        }
    }
    if (led_strip_refresh(strip_) != ESP_OK) {
        return std::unexpected(Err::failed);
    }
    return {};
}

hal::Selftest PixelsWs2812::selftest()
{
    if (strip_ == nullptr) {
        return {false, "not initialized"};
    }
    // As led_ws2812: the RMT owns the pin, so the self-test proves the channel transmits (a dark frame) and that the
    // data line idles low afterwards, which a short to 3V3 or a wrong pin would break. PixelsService shows the picture
    // again after it.
    if (!dark()) {
        return {false, "RMT refresh failed"};
    }
    const auto pin = static_cast<gpio_num_t>(cfg_.gpio);
    gpio_input_enable(pin);
    if (gpio_get_level(pin) != 0) {
        return {false, "data line high at idle (shorted to 3V3?)"};
    }
    return {true, "refresh ok, data line idles low"};
}

}  // namespace fr::drv
