// fr.sensor (design phone-p1 D2): the core-task commands and reports, the source's samples into the ring, and fr_stream's
// POST. Who touches what is in the header's sections.
#include "fr/services/sensor_service.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <utility>

#include "fr/audio/engine.hpp"
#include "fr/audio/rt.hpp"
#include "fr/ota/http_post.hpp"

namespace fr {
namespace {

using Reason = cap::SensorStreamEndReason;
using audio::LockGuard;

void put_u32le(uint8_t *p, uint32_t v)
{
    p[0] = static_cast<uint8_t>(v);
    p[1] = static_cast<uint8_t>(v >> 8);
    p[2] = static_cast<uint8_t>(v >> 16);
    p[3] = static_cast<uint8_t>(v >> 24);
}

uint32_t get_u32le(const uint8_t *p)
{
    return static_cast<uint32_t>(p[0]) | static_cast<uint32_t>(p[1]) << 8 | static_cast<uint32_t>(p[2]) << 16 |
           static_cast<uint32_t>(p[3]) << 24;
}

/** How far a channel moves before `values` is worth a frame: about what a phone at rest never does. */
int64_t deadband(cap::SensorQuantity q, int64_t value)
{
    switch (q) {
    case cap::SensorQuantity::number:
    case cap::SensorQuantity::near:
        return 1;
    case cap::SensorQuantity::acceleration:
    case cap::SensorQuantity::speed:
        return 100;  // 0.1 m/s2, 0.1 m/s
    case cap::SensorQuantity::turn_rate:
        return 2000;  // 2 degrees a second
    case cap::SensorQuantity::angle:
        return 1000;  // 1 degree
    case cap::SensorQuantity::magnetic_field:
        return 1000;  // 1 uT
    case cap::SensorQuantity::pressure:
        return 3000;  // 3 Pa, a step of a stair
    case cap::SensorQuantity::length:
        return 250;
    case cap::SensorQuantity::position:
        return 100;  // about 1 m
    case cap::SensorQuantity::illuminance:
        return std::max<int64_t>(1000, std::abs(value) / 10);  // light is told in ratios
    case cap::SensorQuantity::temperature:
        return 100;
    case cap::SensorQuantity::humidity:
        return 500;
    }
    return 1;
}

}  // namespace

SensorService::SensorService(hal::SensorSource &src, const cap::SensorConfig &cfg) : src_(src), cfg_(cfg)
{
    static_assert(sizeof(ota::HttpPost) <= sizeof(post_store_) && alignof(ota::HttpPost) <= 8);
    static_assert(std::to_underlying(cap::SensorQuantity::humidity) == std::to_underlying(hal::Quantity::humidity) &&
                  std::to_underlying(hal::Quantity::humidity) + 1 == hal::kQuantities);
    static_assert(std::to_underlying(cap::SensorAccess::taken) == std::to_underlying(hal::Access::taken));
    new (post_store_) ota::HttpPost(kStallMs);
    lock_ = audio::Rt::mutex_create();
}

SensorService::~SensorService()
{
    audio::engine().remove_stream(*this);
    if (ready_) {
        static_cast<void>(src_.run(0, false));
    }
    post().~HttpPost();
    const LockGuard g(lock_);
    if (ring_ != nullptr) {
        audio::Rt::release(ring_);
    }
}

ota::HttpPost &SensorService::post()
{
    return *std::launder(reinterpret_cast<ota::HttpPost *>(post_store_));
}

Status SensorService::init(Core &core)
{
    core_ = &core;
    const auto list = src_.channels();
    if (lock_ == nullptr || list.empty() || list.size() > hal::kSensorChannelsMax || src_.max_hz() == 0) {
        return std::unexpected(Err::failed);
    }
    size_t at = 0;
    for (const hal::SensorChannel &c : list) {
        const size_t len = std::strlen(c.name);
        if (len == 0 || at + (at > 0 ? 1 : 0) + len >= sizeof(names_)) {
            return std::unexpected(Err::failed);
        }
        if (at > 0) {
            names_[at++] = ' ';
        }
        std::memcpy(names_ + at, c.name, len);
        at += len;
        static_cast<void>(quantities_.push_back(static_cast<cap::SensorQuantity>(std::to_underlying(c.quantity))));
    }
    channels_ = list.size();
    timer_ = core.timer([this] { on_timer(); });
    if (timer_ == nullptr) {
        return std::unexpected(Err::failed);
    }
    access_ = static_cast<cap::SensorAccess>(src_.access());
    if (auto st = src_.init(core, *this); !st) {
        return st;
    }
    if (!audio::engine().add_stream(*this) || !audio::engine().start_stream()) {
        return std::unexpected(Err::failed);
    }
    ready_ = true;
    drive();
    arm();
    return {};
}

hal::Selftest SensorService::selftest()
{
    if (!ready_) {
        return {false, "sensor: not initialised"};
    }
    return src_.selftest();
}

cap::SensorTraits SensorService::traits() const
{
    return {.max_hz = src_.max_hz(), .quiet = cfg_.idle_ms == 0};
}

// ---- the source's task ----

void SensorService::on_sample(TimeUs at, std::span<const int32_t> values)
{
    if (values.size() != channels_ || channels_ == 0) {
        return;
    }
    const LockGuard g(lock_);
    newest_.at = at;
    newest_.has = true;
    std::copy(values.begin(), values.end(), newest_.v);
    if (!collecting_ || ring_ == nullptr) {
        return;
    }
    const uint32_t index = offered_++;
    if (ring_len_ == kRingSamples) {
        return;  // dropped: the next one kept shows the gap
    }
    uint8_t *p = ring_ + (ring_at_ + ring_len_) % kRingSamples * (4 + sample_bytes());
    put_u32le(p, index);
    put_u32le(p + 4, static_cast<uint32_t>(at));
    for (size_t i = 0; i < channels_; ++i) {
        put_u32le(p + 8 + 4 * i, static_cast<uint32_t>(values[i]));
    }
    ++ring_len_;
}

// ---- core task ----

SensorService::Newest SensorService::newest() const
{
    const LockGuard g(lock_);
    return newest_;
}

Status SensorService::may_use() const
{
    switch (src_.access()) {
    case hal::Access::open:
        break;
    case hal::Access::off:
        return std::unexpected(Err::unsupported);
    case hal::Access::taken:
        return std::unexpected(Err::busy);
    }
    return ready_ ? Status{} : std::unexpected(Err::failed);
}

std::expected<cap::SensorReadResult, Err> SensorService::read()
{
    if (auto st = may_use(); !st) {
        return std::unexpected(st.error());
    }
    const TimeUs now = core_->now();
    const bool quiet = cfg_.idle_ms == 0;
    if (quiet) {
        read_until_ = now + kReadUs;
        drive();
        arm();
    }
    const Newest n = newest();
    if (!n.has || (quiet && now - n.at > kFreshUs)) {
        return std::unexpected(Err::busy);
    }
    cap::SensorReadResult r{};
    for (size_t i = 0; i < channels_; ++i) {
        static_cast<void>(r.values.push_back(n.v[i]));
    }
    r.age_ms = static_cast<uint32_t>(std::max<TimeUs>(0, now - n.at) / 1000);
    return r;
}

std::expected<cap::SensorStreamStartResult, Err> SensorService::stream_start(const cap::SensorStreamStartArgs &args)
{
    if (auto st = may_use(); !st) {
        return std::unexpected(st.error());
    }
    if (streaming_) {
        return std::unexpected(Err::busy);
    }
    const uint16_t hz = std::min(args.has_rate_hz ? args.rate_hz : cfg_.rate_hz, src_.max_hz());
    if (hz == 0) {
        return std::unexpected(Err::invalid_args);
    }
    stream::Endpoint ep{};
    stream::StreamHost *host = stream::stream_host();
    const bool has_ep = host != nullptr && host->endpoint(ep) && ep.ipv4 != 0 && ep.port != 0;
    if (host != nullptr) {
        std::snprintf(device_, sizeof(device_), "%s", host->device_id());
    }
    req_id_.store(args.stream_id, std::memory_order_relaxed);
    req_seconds_.store(args.seconds, std::memory_order_relaxed);
    req_ip_.store(has_ep ? ep.ipv4 : 0, std::memory_order_relaxed);
    req_port_.store(ep.port, std::memory_order_relaxed);
    gen_ = gen_ + 1 == 0 ? 1 : gen_ + 1;
    req_gen_.store(gen_, std::memory_order_release);
    stream_id_ = args.stream_id;
    stream_hz_ = hz;
    streaming_ = true;
    report_streaming(true);
    drive();
    arm();
    audio::engine().wake_stream();
    return cap::SensorStreamStartResult{.rate_hz = hz};
}

Status SensorService::stream_stop(const cap::SensorStreamStopArgs &args)
{
    if (!streaming_ || args.stream_id != stream_id_) {
        return std::unexpected(Err::not_found);
    }
    stop_here();
    return {};
}

void SensorService::stop_here()
{
    if (streaming_ && stop_gen_.load(std::memory_order_relaxed) != gen_) {
        stop_reason_.store(std::to_underlying(Reason::stopped), std::memory_order_relaxed);
        stop_gen_.store(gen_, std::memory_order_release);
        audio::engine().wake_stream();
    }
}

void SensorService::access_changed()
{
    if (!ready_) {
        return;
    }
    tell_access();
    if (access_ != cap::SensorAccess::open && streaming_ && stop_gen_.load(std::memory_order_relaxed) != gen_) {
        const Reason why = access_ == cap::SensorAccess::taken ? Reason::interrupted : Reason::stopped;
        stop_reason_.store(std::to_underlying(why), std::memory_order_relaxed);
        stop_gen_.store(gen_, std::memory_order_release);
        audio::engine().wake_stream();
    }
    if (access_ != cap::SensorAccess::open) {
        read_until_ = 0;
        const LockGuard g(lock_);
        newest_.has = false;  // what was measured before is not what is there when it is open again
    }
    drive();
    arm();
}

void SensorService::tell_access()
{
    const auto now = static_cast<cap::SensorAccess>(src_.access());
    if (now != access_) {
        access_ = now;
        report_access(access_);
    }
}

void SensorService::drive()
{
    const bool open = access_ == cap::SensorAccess::open;
    const bool idle = cfg_.idle_ms != 0 || read_until_ > core_->now();
    const uint16_t hz = !open ? 0 : streaming_ ? stream_hz_ : idle ? std::min(kIdleHz, src_.max_hz()) : 0;
    const bool every = open && streaming_;
    if (asked_hz_ == hz && asked_streaming_ == every) {
        return;
    }
    asked_hz_ = hz;
    asked_streaming_ = every;
    if (!src_.run(hz, every) && every && stop_gen_.load(std::memory_order_relaxed) != gen_) {
        stop_reason_.store(std::to_underlying(Reason::error), std::memory_order_relaxed);
        stop_gen_.store(gen_, std::memory_order_release);
        audio::engine().wake_stream();
    }
}

void SensorService::arm()
{
    if (streaming_) {
        timer_->start(kStreamPollUs);
    } else if (access_ == cap::SensorAccess::open && (cfg_.idle_ms != 0 || read_until_ != 0)) {
        timer_->start(kIdlePollUs);
    } else {
        timer_->stop();
    }
}

bool SensorService::moved(size_t channel, int32_t was, int32_t is) const
{
    if (was == is) {
        return false;
    }
    if (was == hal::kSensorNoValue || is == hal::kSensorNoValue) {
        return true;
    }
    int64_t by = std::abs(static_cast<int64_t>(is) - was);
    if (quantities_[channel] == cap::SensorQuantity::angle && by > 180'000) {
        by = std::abs(360'000 - by);  // 359 degrees and 1 are 2 apart
    }
    return by >= deadband(quantities_[channel], was);
}

void SensorService::tell_values(TimeUs now)
{
    if (cfg_.idle_ms == 0 || access_ != cap::SensorAccess::open) {
        return;
    }
    const Newest n = newest();
    if (!n.has) {
        return;
    }
    bool news = values_.size() != channels_;
    bool at_once = news;
    for (size_t i = 0; !at_once && i < channels_; ++i) {
        if (moved(i, values_[i], n.v[i])) {
            news = true;
            at_once = quantities_[i] == cap::SensorQuantity::near || values_[i] == hal::kSensorNoValue ||
                      n.v[i] == hal::kSensorNoValue;
        }
    }
    if (!news || (!at_once && now - told_at_ < static_cast<TimeUs>(cfg_.idle_ms) * 1000)) {
        return;
    }
    told_at_ = now;
    values_ = {};
    for (size_t i = 0; i < channels_; ++i) {
        static_cast<void>(values_.push_back(n.v[i]));
    }
    report_values(values_, n.at);
}

void SensorService::on_timer()
{
    const TimeUs now = core_->now();
    tell_values(now);
    if (read_until_ != 0 && now >= read_until_) {
        read_until_ = 0;
    }
    if (streaming_ && end_gen_.load(std::memory_order_acquire) == gen_) {
        streaming_ = false;
        report_streaming(false);
        emit_stream_ended({.stream_id = stream_id_,
                           .reason = static_cast<Reason>(end_reason_.load(std::memory_order_relaxed)),
                           .samples = end_samples_.load(std::memory_order_relaxed),
                           .dropped = end_dropped_.load(std::memory_order_relaxed)});
    }
    drive();
    arm();
}

// ---- fr_stream ----

bool SensorService::stream_pass()
{
    const TimeUs now = core_->now();
    switch (st_) {
    case StreamState::idle: {
        const uint32_t g = req_gen_.load(std::memory_order_acquire);
        if (g == st_gen_) {
            return false;
        }
        begin_stream(g, now);
        return true;
    }
    case StreamState::connecting: {
        const auto up = post().pump(kSendSliceMs);
        if (!up) {
            end_stream(Reason::net_lost, 0);  // refused, or not up in kStallMs
        } else if (*up) {
            const LockGuard g(lock_);
            ring_at_ = ring_len_ = 0;
            offered_ = 0;
            collecting_ = true;
            last_block_ = now;
            st_ = StreamState::streaming;
        }
        return true;
    }
    case StreamState::streaming:
        return stream_step(now);
    case StreamState::answering: {
        const auto in = post().pump_answer(kSendSliceMs);
        if (in && !*in) {
            return true;
        }
        last_status_.store(post().status(), std::memory_order_relaxed);
        end_stream(in && post().status() == 200 ? finish_reason_ : Reason::net_lost, end_index_);
        return true;
    }
    }
    return false;
}

void SensorService::begin_stream(uint32_t gen, TimeUs now)
{
    st_gen_ = gen;
    seq_ = 0;
    sent_ = 0;
    sent_end_ = 0;
    block_count_ = 0;
    finishing_ = false;
    end_index_ = 0;
    const uint32_t seconds = req_seconds_.load(std::memory_order_relaxed);
    deadline_ = seconds > 0 ? now + static_cast<TimeUs>(seconds) * 1'000'000 : 0;
    const uint32_t ip = req_ip_.load(std::memory_order_relaxed);
    if (ip == 0) {
        end_stream(Reason::net_lost, 0);
        return;
    }
    const size_t ring = kRingSamples * (4 + sample_bytes());
    auto *mem = static_cast<uint8_t *>(audio::Rt::alloc(ring + kSampleBlockHeadBytes + kBlockSamples * sample_bytes()));
    if (mem == nullptr) {
        end_stream(Reason::error, 0);
        return;
    }
    {
        const LockGuard g(lock_);
        ring_ = mem;
    }
    block_ = mem + ring;
    char host[16];
    stream::format_ipv4(ip, host, sizeof(host));
    char path[40];
    std::snprintf(path, sizeof(path), "/v1/stream/in/%u", static_cast<unsigned>(req_id_.load(std::memory_order_relaxed)));
    char headers[96];
    std::snprintf(headers, sizeof(headers), "X-Fr-Device: %s\r\nX-Fr-Kind: samples\r\nX-Fr-Format: smp1\r\n", device_);
    if (!post().begin_start(host, static_cast<uint16_t>(req_port_.load(std::memory_order_relaxed)), path, headers)) {
        end_stream(Reason::net_lost, 0);
        return;
    }
    st_ = StreamState::connecting;
}

size_t SensorService::fill_block()
{
    const LockGuard g(lock_);
    size_t n = 0;
    uint32_t first = 0;
    while (n < kBlockSamples && ring_len_ > 0) {
        const uint8_t *p = ring_ + ring_at_ * (4 + sample_bytes());
        const uint32_t index = get_u32le(p);
        if (n == 0) {
            first = index;
        } else if (index != first + n) {
            break;  // samples were dropped here: the next block says so by its first_index
        }
        std::memcpy(block_ + kSampleBlockHeadBytes + n * sample_bytes(), p + 4, sample_bytes());
        ring_at_ = (ring_at_ + 1) % kRingSamples;
        --ring_len_;
        ++n;
    }
    if (n > 0) {
        put_u32le(block_, seq_);
        put_u32le(block_ + 4, first);
        put_u32le(block_ + 8, static_cast<uint32_t>(channels_));
        block_end_ = first + static_cast<uint32_t>(n);
    }
    return n;
}

bool SensorService::stream_step(TimeUs now)
{
    if (!finishing_) {
        const bool stop = stop_gen_.load(std::memory_order_acquire) == st_gen_;
        if (stop || (deadline_ != 0 && now >= deadline_)) {
            finishing_ = true;
            finish_reason_ = stop ? static_cast<Reason>(stop_reason_.load(std::memory_order_relaxed)) : Reason::done;
            const LockGuard g(lock_);
            collecting_ = false;  // what came until now belongs to the stream, nothing later
            end_index_ = offered_;
        }
    }
    if (block_count_ > 0) {
        const auto gone = post().pump(kSendSliceMs);
        if (!gone) {
            end_stream(Reason::net_lost, sent_end_);
        } else if (*gone) {
            ++seq_;
            sent_ += block_count_;
            sent_end_ = block_end_;
            block_count_ = 0;
        }
        return true;
    }
    if (post().answered()) {
        last_status_.store(post().status(), std::memory_order_relaxed);
        end_stream(Reason::net_lost, sent_end_);  // the hub refused, or went away, before the end
        return true;
    }
    size_t waiting = 0;
    {
        const LockGuard g(lock_);
        waiting = ring_len_;
    }
    if (waiting > 0 && (finishing_ || waiting >= kBlockSamples || now - last_block_ >= static_cast<TimeUs>(kBlockMs) * 1000)) {
        last_block_ = now;
        const size_t n = fill_block();
        if (!post().begin_chunk({}, {block_, kSampleBlockHeadBytes + n * sample_bytes()})) {
            end_stream(Reason::net_lost, sent_end_);
            return true;
        }
        block_count_ = static_cast<uint32_t>(n);
        return true;
    }
    if (!finishing_) {
        return false;
    }
    if (!post().begin_finish()) {
        end_stream(Reason::net_lost, end_index_);
        return true;
    }
    st_ = StreamState::answering;
    return true;
}

void SensorService::end_stream(Reason why, uint32_t samples)
{
    post().close();
    uint8_t *mem = nullptr;
    {
        const LockGuard g(lock_);
        collecting_ = false;
        ring_len_ = 0;
        mem = std::exchange(ring_, nullptr);
    }
    block_ = nullptr;
    block_count_ = 0;
    if (mem != nullptr) {
        audio::Rt::release(mem);
    }
    end_reason_.store(std::to_underlying(why), std::memory_order_relaxed);
    end_samples_.store(samples, std::memory_order_relaxed);
    end_dropped_.store(samples - std::min(sent_, samples), std::memory_order_relaxed);
    end_gen_.store(st_gen_, std::memory_order_release);
    st_ = StreamState::idle;
}

}  // namespace fr
