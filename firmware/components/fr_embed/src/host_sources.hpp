// A camera and a microphone that belong to the program around the node (design phone-p1 D3): the program is asked to
// start and stop them and hands over its pictures and samples from threads of its own; CameraService and AudioInService
// see the drivers they know. Both outlive a boot of the node (fr.node.reboot), as the hardware of a board does.
#pragma once

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <span>
#include <vector>

#include "fr/audio/engine.hpp"
#include "fr/hal/audio.hpp"
#include "fr/hal/camera.hpp"
#include "fr_node.h"

namespace fr::embed {

/** What the program changes from its own threads and the node's thread carries to the service. */
struct Switches {
    std::atomic<hal::Access> access{hal::Access::open};
    std::atomic<bool> access_new{false};
    std::atomic<bool> stop{false};
};

/** A camera that is handed its pictures: the newest one waits for the stream, an older one is replaced. */
class HostCamera final : public hal::Camera
{
public:
    /** What the program is asked for; `running` false: the last stream ended. fr_stream's thread, or the node's. */
    std::function<void(const fr_node_camera_wish &)> on_wish;
    Switches switches;

    /** The program's threads. False when no stream wants it: the program may go on, it is not kept. */
    bool give(const uint8_t *jpeg, size_t len, uint32_t age_us)
    {
        if (jpeg == nullptr || len == 0) {
            return false;
        }
        {
            const std::lock_guard g(mu_);
            if (!running_ || clock_ == nullptr) {
                return false;
            }
            newest_.assign(jpeg, jpeg + len);
            has_ = true;
            ++made_;
            t_us_ = static_cast<uint32_t>(clock_->now() - static_cast<TimeUs>(age_us));
        }
        audio::engine().wake_stream();
        return true;
    }

    Status init(Core &core) override
    {
        const std::lock_guard g(mu_);
        clock_ = &core;
        return {};
    }
    Status start(const hal::CameraInit &i) override
    {
        settings_ = i.settings;
        return {};
    }
    Status stop() override { return {}; }
    bool running() const override { return true; }
    bool ready() const override
    {
        const std::lock_guard g(mu_);
        return has_;
    }
    Status grab(hal::Frame &out, uint32_t) override
    {
        const std::lock_guard g(mu_);
        if (!has_) {
            return std::unexpected(Err::busy);
        }
        has_ = false;
        std::swap(newest_, sending_);
        out.jpeg = sending_;
        out.t_us = t_us_;
        out.made = made_;
        return {};
    }
    void release(hal::Frame &) override {}
    Status set(const hal::CameraSettings &s) override
    {
        settings_ = s;
        if (running_) {
            wish();
        }
        return {};
    }
    void streaming(bool on) override
    {
        {
            const std::lock_guard g(mu_);
            if (running_ == on) {
                return;
            }
            running_ = on;
            has_ = false;
            made_ = 0;
        }
        said_ = {};
        wish();
    }
    bool tunes() const override { return false; }
    hal::Access access() const override { return switches.access.load(std::memory_order_acquire); }
    uint8_t sensor() const override { return hal::kSensorUnknown; }
    hal::Selftest selftest() override { return {true, "camera: the program's own"}; }

    /** The node's boot is over, its tasks have ended: a program that still films is told to stop. */
    void boot_over()
    {
        streaming(false);
        const std::lock_guard g(mu_);
        clock_ = nullptr;
    }

    /** fr.camera's quality (4..63, lower is better, a sensor's scale) as the 1..100 an encoder takes; 12 is 60. */
    static uint8_t percent(uint8_t quality)
    {
        const int q = std::clamp<int>(quality, 4, 63);
        return static_cast<uint8_t>(q <= 12 ? 90 - (q - 4) * 30 / 8 : std::max(5, 60 - (q - 12) * 10 / 7));
    }

private:
    void wish()
    {
        const hal::FrameDims d = hal::frame_dims(settings_.frame_size);
        const uint16_t part = settings_.half ? 2 : 1;
        const fr_node_camera_wish w{.running = running_,
                                    .long_side = static_cast<uint16_t>(d.width / part),
                                    .short_side = static_cast<uint16_t>(d.height / part),
                                    .quality = percent(settings_.quality),
                                    .max_fps = settings_.max_fps};
        // Only a change is said: the settings also carry what a program's camera has nothing of.
        if (w.running == said_.running && w.long_side == said_.long_side && w.short_side == said_.short_side &&
            w.quality == said_.quality && w.max_fps == said_.max_fps) {
            return;
        }
        said_ = w;
        if (on_wish) {
            on_wish(w);
        }
    }

    mutable std::mutex mu_;
    Core *clock_ = nullptr;
    bool has_ = false;
    uint32_t t_us_ = 0;
    uint32_t made_ = 0;
    std::vector<uint8_t> newest_;
    std::vector<uint8_t> sending_;    // the stream's, from grab() to the next one
    std::atomic<bool> running_{false};
    // fr_stream's
    hal::CameraSettings settings_{};
    fr_node_camera_wish said_{};
};

/** A microphone that is handed its samples: up to half a second waits, more is lost and counted. */
class HostMic final : public hal::AudioSource
{
public:
    /** The program is asked to run its microphone at this rate, or (0) to stop it. fr_audio's thread, or the node's. */
    std::function<void(uint32_t sample_hz)> on_rate;
    Switches switches;

    explicit HostMic(uint32_t max_hz) : max_hz_(max_hz) {}

    /** The program's threads, one at a time. False when nothing listens. */
    bool give(const int16_t *samples, size_t count)
    {
        if (samples == nullptr) {
            return false;
        }
        {
            const std::lock_guard g(mu_);
            const uint32_t hz = rate_.load();
            if (hz == 0) {
                return false;
            }
            const size_t room = hz / 2 - std::min<size_t>(hz / 2, waiting_.size());
            const size_t take = std::min(count, room);
            waiting_.insert(waiting_.end(), samples, samples + take);
            lost_ += count - take;
        }
        came_.notify_one();
        return true;
    }

    Status init(Core &) override { return {}; }
    Status start(uint32_t sample_hz) override
    {
        if (rate_.load() != 0) {
            return std::unexpected(Err::busy);
        }
        {
            const std::lock_guard g(mu_);
            waiting_.clear();
            lost_ = 0;
            rate_.store(sample_hz);
        }
        last_ = std::chrono::steady_clock::now();
        if (on_rate) {
            on_rate(sample_hz);
        }
        return {};
    }
    std::expected<size_t, Err> read(std::span<int32_t> frames, uint32_t timeout_ms) override
    {
        if (rate_.load() == 0) {
            return std::unexpected(Err::failed);
        }
        std::unique_lock lock(mu_);
        came_.wait_for(lock, std::chrono::milliseconds(timeout_ms), [&] { return waiting_.size() >= frames.size(); });
        const size_t n = std::min(frames.size(), waiting_.size());
        for (size_t i = 0; i < n; ++i) {
            frames[i] = static_cast<int32_t>(static_cast<uint32_t>(static_cast<uint16_t>(waiting_[i])) << 16);
        }
        waiting_.erase(waiting_.begin(), waiting_.begin() + static_cast<std::ptrdiff_t>(n));
        const auto now = std::chrono::steady_clock::now();
        if (n > 0) {
            last_ = now;
        } else if (now - last_ > kSilent) {
            return std::unexpected(Err::failed);  // the program never started it, or it went away: the stream ends `error`
        }
        return n;
    }
    Status stop() override
    {
        if (rate_.exchange(0) != 0 && on_rate) {
            on_rate(0);
        }
        return {};
    }
    uint32_t sample_hz() const override { return rate_.load(); }
    uint32_t max_sample_hz() const override { return max_hz_; }
    uint8_t bits() const override { return 16; }
    uint32_t overruns() const override
    {
        const std::lock_guard g(mu_);
        return static_cast<uint32_t>(lost_ / kLostUnit);
    }
    bool noticed() const override { return true; }
    hal::Access access() const override { return switches.access.load(std::memory_order_acquire); }
    hal::Selftest selftest() override { return {true, "audio_in: the program's own"}; }

    /** The node's boot is over, its tasks have ended: a program that still listens is told to stop. */
    void boot_over() { static_cast<void>(stop()); }

private:
    /** A microphone starts within a second or so; one that says nothing for this long is not there. */
    static constexpr std::chrono::seconds kSilent{5};
    /** What AudioInService counts a lost buffer as (its kReadFrames): it puts zeros in their place, so time is kept. */
    static constexpr size_t kLostUnit = 240;

    const uint32_t max_hz_;
    mutable std::mutex mu_;
    std::condition_variable came_;
    std::deque<int16_t> waiting_;
    size_t lost_ = 0;
    std::atomic<uint32_t> rate_{0};
    std::chrono::steady_clock::time_point last_{};  // fr_audio's
};

}  // namespace fr::embed
