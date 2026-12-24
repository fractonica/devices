// fr:realtime
#include "fr/services/pixels_service.hpp"

#include <algorithm>

#include "fr/services/pixel_effects.hpp"

namespace fr {
namespace {

hal::Rgb rgb_of(uint32_t c)
{
    return {static_cast<uint8_t>(c >> 16), static_cast<uint8_t>(c >> 8), static_cast<uint8_t>(c)};
}

/** "<prefix>.p<port>" (at most 15 characters: "pxc.p255"). */
template <size_t N>
void make_key(std::array<char, N> &out, const char *prefix, uint8_t port)
{
    size_t i = 0;
    for (const char *p = prefix; *p != '\0' && i + 1 < N; ++p) {
        out[i++] = *p;
    }
    for (char c : {'.', 'p'}) {
        if (i + 1 < N) {
            out[i++] = c;
        }
    }
    char digits[3];
    size_t nd = 0;
    unsigned v = port;
    do {
        digits[nd++] = static_cast<char>('0' + v % 10);
        v /= 10;
    } while (v != 0 && nd < sizeof(digits));
    while (nd > 0 && i + 1 < N) {
        out[i++] = digits[--nd];
    }
    out[i] = '\0';
}

// What is kept: "pxc" count (bits 0-15), order (16-19), layout (20-23), origin (24-27); "pxl" width (0-15) and
// height (16-31). A value that does not decode to a valid chain is ignored (config count, a strip).
int32_t pack_chain(uint16_t count, uint8_t order, uint8_t layout, uint8_t origin)
{
    return static_cast<int32_t>(static_cast<uint32_t>(count) | static_cast<uint32_t>(order & 0xF) << 16 |
                                static_cast<uint32_t>(layout & 0xF) << 20 | static_cast<uint32_t>(origin & 0xF) << 24);
}

}  // namespace

PixelsService::PixelsService(hal::PixelOutput &out, hal::Settings &settings, const cap::PixelsConfig &cfg)
    : out_(out), settings_(settings), cfg_(cfg)
{
    brightness_ = std::min(cfg.brightness, cfg.max_brightness);
    chain_.count = cfg.count;
    chain_.layout = cfg.layout;
    chain_.width = cfg.layout == cap::PixelsLayout::strip ? 0 : cfg.width;
    chain_.height = cfg.layout == cap::PixelsLayout::strip ? 0 : cfg.height;
    chain_.origin = cfg.origin;
}

Status PixelsService::init(Core &core)
{
    core_ = &core;
    timer_ = core.timer([this] { on_cycle(); });
    frame_timer_ = core.timer([this] { on_frame(); });
    if (timer_ == nullptr || frame_timer_ == nullptr) {
        return std::unexpected(Err::failed);
    }
    if (auto st = out_.init(core); !st) {
        return st;
    }
    features_ = out_.features();
    if (!buf_.make(std::min(features_.max_count, kMaxPixels), !features_.effects)) {
        return std::unexpected(Err::failed);  // no LEDs, or no memory for them
    }
    make_key(key_chain_, "pxc", port());
    make_key(key_layout_, "pxl", port());
    if (!chain_ok(chain_)) {
        chain_ = Chain{.count = std::min<uint16_t>(std::max<uint16_t>(cfg_.count, 1), buf_.size)};
    }
    load();
    if (auto st = apply_chain(); !st) {
        return st;
    }
    return show_steady();
}

hal::Selftest PixelsService::selftest()
{
    hal::Selftest r = out_.selftest();
    (void)show_steady();  // the self-test drove the chain: show what it is supposed to
    return r;
}

bool PixelsService::chain_ok(const Chain &c) const
{
    if (c.count < 1 || c.count > buf_.size || !cap::is_known(c.order) ||
        !cap::is_known(c.layout) || !cap::is_known(c.origin)) {
        return false;
    }
    if (c.layout == cap::PixelsLayout::strip) {
        return true;
    }
    return c.width >= 1 && c.height >= 1 && static_cast<uint32_t>(c.width) * c.height == c.count;
}

void PixelsService::load()
{
    auto packed = settings_.get_i32(key_chain_.data());
    if (!packed) {
        return;
    }
    const auto v = static_cast<uint32_t>(*packed);
    Chain c;
    c.count = static_cast<uint16_t>(v & 0xFFFF);
    c.order = static_cast<cap::PixelsColorOrder>(v >> 16 & 0xF);
    c.layout = static_cast<cap::PixelsLayout>(v >> 20 & 0xF);
    c.origin = static_cast<cap::PixelsOrigin>(v >> 24 & 0xF);
    if (auto dims = settings_.get_i32(key_layout_.data())) {
        c.width = static_cast<uint16_t>(static_cast<uint32_t>(*dims) & 0xFFFF);
        c.height = static_cast<uint16_t>(static_cast<uint32_t>(*dims) >> 16);
    }
    if (chain_ok(c)) {
        chain_ = c;
    }
}

Status PixelsService::store()
{
    auto st = settings_.set_i32(key_chain_.data(), pack_chain(chain_.count, static_cast<uint8_t>(chain_.order),
                                                                static_cast<uint8_t>(chain_.layout),
                                                                static_cast<uint8_t>(chain_.origin)));
    if (!st) {
        return st;
    }
    return settings_.set_i32(key_layout_.data(),
                             static_cast<int32_t>(static_cast<uint32_t>(chain_.width) |
                                                  static_cast<uint32_t>(chain_.height) << 16));
}

Status PixelsService::apply_chain()
{
    return out_.configure(chain_.count, chain_.order == cap::PixelsColorOrder::rgb ? hal::PixelOrder::rgb
                                                                                    : hal::PixelOrder::grb);
}

Status PixelsService::configure(const cap::PixelsConfigureArgs &args)
{
    Chain c = chain_;
    if (args.has_count) {
        c.count = args.count;
    }
    if (args.has_order) {
        c.order = args.order;
    }
    if (args.has_layout) {
        c.layout = args.layout;
    }
    if (args.has_width) {
        c.width = args.width;
    }
    if (args.has_height) {
        c.height = args.height;
    }
    if (args.has_origin) {
        c.origin = args.origin;
    }
    if (c.layout == cap::PixelsLayout::strip) {
        c.width = 0;
        c.height = 0;
    }
    if (!chain_ok(c)) {
        return std::unexpected(Err::invalid_args);
    }
    const Chain before = chain_;
    chain_ = c;
    if (auto st = apply_chain(); !st) {
        chain_ = before;
        (void)apply_chain();
        return st;
    }
    (void)store();  // kept when it can be; the chain works either way
    report_chain(before);
    return show_steady();
}

Status PixelsService::set(const cap::PixelsSetArgs &args)
{
    const bool was_on = on_;
    const uint8_t was_brightness = brightness_;
    const uint32_t was_color = color_;
    if (args.has_on) {
        on_ = args.on;
    }
    if (args.has_brightness) {
        brightness_ = std::min(args.brightness, cfg_.max_brightness);
    }
    if (args.has_color) {
        color_ = args.color & 0xFFFFFF;
        std::fill_n(buf_.frame.get(), buf_.size, rgb_of(color_));
    }
    Status st = show_steady();
    if (on_ != was_on) {
        report_on(on_);
    }
    if (brightness_ != was_brightness) {
        report_brightness(brightness_);
    }
    if (color_ != was_color) {
        report_color(color_);
    }
    return st;
}

Status PixelsService::fill(const cap::PixelsFillArgs &args)
{
    if (buf_.size == 0) {
        return std::unexpected(Err::failed);  // init failed: nothing to show it on
    }
    if (args.start >= chain_.count) {
        return std::unexpected(Err::invalid_args);
    }
    const uint16_t n = std::min<uint16_t>(args.len, chain_.count - args.start);
    std::fill_n(buf_.frame.get() + args.start, n, rgb_of(args.color));
    return show_steady();
}

Status PixelsService::pixels(const cap::PixelsPixelsArgs &args)
{
    if (buf_.size == 0) {
        return std::unexpected(Err::failed);  // init failed: nothing to show it on
    }
    const size_t n = args.data.size() / 3;
    if (args.data.size() % 3 != 0 || n == 0 || args.start >= chain_.count || args.start + n > chain_.count) {
        return std::unexpected(Err::invalid_args);
    }
    for (size_t i = 0; i < n; ++i) {
        buf_.frame[args.start + i] = {args.data[i * 3], args.data[i * 3 + 1], args.data[i * 3 + 2]};
    }
    return show_steady();
}

uint16_t PixelsService::index_of(uint16_t x, uint16_t y) const
{
    const uint16_t w = chain_.width;
    const uint16_t h = chain_.height;
    const bool right = chain_.origin == cap::PixelsOrigin::top_right || chain_.origin == cap::PixelsOrigin::bottom_right;
    const bool bottom =
        chain_.origin == cap::PixelsOrigin::bottom_left || chain_.origin == cap::PixelsOrigin::bottom_right;
    const uint16_t row = bottom ? h - 1 - y : y;
    uint16_t col = right ? w - 1 - x : x;
    if (chain_.layout == cap::PixelsLayout::serpentine && row % 2 == 1) {
        col = w - 1 - col;
    }
    return static_cast<uint16_t>(row * w + col);
}

Status PixelsService::bitmap(const cap::PixelsBitmapArgs &args)
{
    if (buf_.size == 0) {
        return std::unexpected(Err::failed);  // init failed: nothing to show it on
    }
    if (chain_.layout == cap::PixelsLayout::strip) {
        return std::unexpected(Err::invalid_args);
    }
    const size_t stride = (chain_.width + 7u) / 8u;
    if (args.data.size() != stride * chain_.height) {
        return std::unexpected(Err::invalid_args);
    }
    const hal::Rgb fg = rgb_of(args.color);
    const hal::Rgb bg = rgb_of(args.bg);
    for (uint16_t y = 0; y < chain_.height; ++y) {
        for (uint16_t x = 0; x < chain_.width; ++x) {
            const bool lit = args.data[y * stride + x / 8] >> (7 - x % 8) & 1;
            buf_.frame[index_of(x, y)] = lit ? fg : bg;
        }
    }
    return show_steady();
}

Status PixelsService::play(const cap::PixelsPlayArgs &args)
{
    if (buf_.size == 0) {
        return std::unexpected(Err::failed);  // init failed: nothing to show it on
    }
    if (args.effect == cap::PixelsEffect::none) {
        return stop();
    }
    const hal::PixelEffect e{
        .effect = static_cast<uint8_t>(args.effect),
        .color = rgb_of(args.has_color ? args.color : color_),
        .color2 = rgb_of(args.has_color2 ? args.color2 : 0),
        .period_ms = args.period_ms,
        .size = args.size,
        .density = args.density,
        .reverse = args.reverse,
    };
    const bool changed = effect_ != args.effect;
    timer_->stop();
    frame_timer_->stop();
    if (features_.effects) {
        if (auto st = out_.play(e, on_ ? brightness_ : 0); !st) {
            end_effect();
            (void)show_steady();
            return st;
        }
    } else {
        fx_ = e;
        fx_started_ = core_->now();
        std::fill_n(buf_.fx_level.get(), buf_.size, uint8_t{0});
        fx_rng_ = 0x2545F491u;
        effect_ = args.effect;  // on_frame renders while an effect is set
        on_frame();
    }
    effect_ = args.effect;
    cycles_left_ = args.count;
    period_us_ = static_cast<uint32_t>(args.period_ms) * 1000;
    if (cycles_left_ != 0) {
        timer_->start(period_us_);
    }
    if (changed) {
        report_effect(effect_);
    }
    return {};
}

Status PixelsService::stop()
{
    if (effect_ == cap::PixelsEffect::none) {
        return {};
    }
    return show_steady();
}

void PixelsService::on_cycle()
{
    if (effect_ == cap::PixelsEffect::none) {
        return;
    }
    if (--cycles_left_ != 0) {
        timer_->start(period_us_);
        return;
    }
    const cap::PixelsEffect done = effect_;
    (void)show_steady();
    emit_effect_done({.effect = done});
}

void PixelsService::on_frame()
{
    if (effect_ == cap::PixelsEffect::none || features_.effects) {
        return;
    }
    const auto t_ms = static_cast<uint32_t>((core_->now() - fx_started_) / 1000);
    const std::span<hal::Rgb> frame(buf_.fx_frame.get(), chain_.count);
    pixels::render(fx_, t_ms, frame, std::span<uint8_t>(buf_.fx_level.get(), chain_.count), fx_rng_);
    (void)out_.show(frame, on_ ? brightness_ : 0);  // a failed frame is followed by the next
    frame_timer_->start(20'000);
}

void PixelsService::end_effect()
{
    timer_->stop();
    frame_timer_->stop();
    if (effect_ != cap::PixelsEffect::none) {
        effect_ = cap::PixelsEffect::none;
        report_effect(effect_);
    }
}

Status PixelsService::show_steady()
{
    end_effect();
    if (buf_.size == 0) {
        return std::unexpected(Err::failed);  // init failed: nothing to show it on
    }
    return out_.show(std::span<const hal::Rgb>(buf_.frame.get(), chain_.count), on_ ? brightness_ : 0);
}

void PixelsService::report_chain(const Chain &before)
{
    if (chain_.count != before.count) {
        report_count(chain_.count);
    }
    if (chain_.order != before.order) {
        report_order(chain_.order);
    }
    if (chain_.layout != before.layout) {
        report_layout(chain_.layout);
    }
    if (chain_.width != before.width) {
        report_width(chain_.width);
    }
    if (chain_.height != before.height) {
        report_height(chain_.height);
    }
    if (chain_.origin != before.origin) {
        report_origin(chain_.origin);
    }
}

}  // namespace fr
