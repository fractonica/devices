// The cameras, microphones, buttons, sensors, lamps, vibrations and the screen that belong to the program around the node
// (design phone-p1 D3, screen-s1 D2): the program is asked to start and stop them and hands over its pictures, samples and
// presses from threads of its own; the services see the drivers they know. All outlive a boot of the node
// (fr.node.reboot), as the hardware of a board does.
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
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "fr/audio/engine.hpp"
#include "fr/hal/audio.hpp"
#include "fr/hal/button.hpp"
#include "fr/hal/camera.hpp"
#include "fr/hal/light.hpp"
#include "fr/hal/power_cell.hpp"
#include "fr/hal/sensor.hpp"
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

/** A button the program presses: its presses wait, each with its time, until the node's thread takes them. */
class HostButton final : public hal::ButtonSource
{
public:
    Switches switches;

    /** The program's threads. */
    void set(bool pressed)
    {
        const std::lock_guard g(mu_);
        const bool last = waiting_.empty() ? pressed_.load() : waiting_.back().first;
        if (clock_ != nullptr && pressed != last && waiting_.size() < kWaiting) {
            waiting_.emplace_back(pressed, clock_->now());
        }
    }

    Status init(Core &core, hal::ButtonSink &sink) override
    {
        const std::lock_guard g(mu_);
        clock_ = &core;
        sink_ = &sink;
        pressed_ = false;
        waiting_.clear();
        return {};
    }
    bool level_pressed() const override { return pressed_; }
    hal::Selftest selftest() override { return {true, "button: the program's own"}; }

    /** What was pressed since the last turn. The node's thread. */
    void turn()
    {
        for (;;) {
            std::pair<bool, TimeUs> edge;
            {
                const std::lock_guard g(mu_);
                if (waiting_.empty() || sink_ == nullptr) {
                    return;
                }
                edge = waiting_.front();
                waiting_.pop_front();
                pressed_ = edge.first;
            }
            sink_->on_button_edge(edge.first, edge.second, 1);
        }
    }
    void boot_over()
    {
        const std::lock_guard g(mu_);
        clock_ = nullptr;
        sink_ = nullptr;
        waiting_.clear();
    }

private:
    static constexpr size_t kWaiting = 32;
    std::mutex mu_;
    Core *clock_ = nullptr;
    hal::ButtonSink *sink_ = nullptr;
    std::deque<std::pair<bool, TimeUs>> waiting_;
    std::atomic<bool> pressed_{false};
};

/** A sensor that is handed its samples. */
class HostSensor final : public hal::SensorSource
{
public:
    /** The program is asked to measure this often, or (0) to rest. The node's thread. */
    std::function<void(const fr_node_sensor_wish &)> on_wish;
    Switches switches;

    HostSensor(std::vector<std::pair<std::string, hal::Quantity>> channels, uint16_t max_hz) : names_(std::move(channels)), max_hz_(max_hz)
    {
        for (const auto &[name, quantity] : names_) {
            channels_.push_back({name.c_str(), quantity});
        }
    }

    /** The program's threads, one at a time. False when nothing is measured now, or `count` is not the channels'. */
    bool give(const int32_t *values, size_t count, uint32_t age_us)
    {
        const std::lock_guard g(mu_);
        if (values == nullptr || count != channels_.size() || sink_ == nullptr || !running_) {
            return false;
        }
        sink_->on_sample(clock_->now() - static_cast<TimeUs>(age_us), {values, count});
        return true;
    }

    Status init(Core &core, hal::SensorSink &sink) override
    {
        const std::lock_guard g(mu_);
        clock_ = &core;
        sink_ = &sink;
        return {};
    }
    std::span<const hal::SensorChannel> channels() const override { return channels_; }
    uint16_t max_hz() const override { return max_hz_; }
    Status run(uint16_t rate_hz, bool streaming) override
    {
        {
            const std::lock_guard g(mu_);
            if (said_.rate_hz == rate_hz && said_.streaming == streaming) {
                return {};
            }
            said_ = {.streaming = streaming, .rate_hz = rate_hz};
            running_ = rate_hz > 0;
        }
        if (on_wish) {
            on_wish(said_);
        }
        return {};
    }
    hal::Access access() const override { return switches.access.load(std::memory_order_acquire); }
    hal::Selftest selftest() override { return {true, "sensor: the program's own"}; }

    /** The node's boot is over: a program that still measures is told to rest. */
    void boot_over()
    {
        {
            const std::lock_guard g(mu_);
            sink_ = nullptr;
            clock_ = nullptr;
        }
        static_cast<void>(run(0, false));
    }

private:
    std::mutex mu_;
    Core *clock_ = nullptr;
    hal::SensorSink *sink_ = nullptr;
    const std::vector<std::pair<std::string, hal::Quantity>> names_;
    std::vector<hal::SensorChannel> channels_;
    const uint16_t max_hz_;
    bool running_ = false;
    fr_node_sensor_wish said_{};  // the node's thread, and under mu_
};

/** A lamp the program lights. All of it on the node's thread but the switches. */
class HostLamp final : public hal::LightOutput
{
public:
    /** The program is asked to shine this brightly, 1 to 255, or (0) not at all. */
    std::function<void(uint8_t brightness)> on_shine;
    Switches switches;

    Status init(Core &) override { return {}; }
    hal::LightFeatures features() const override { return {.rgb = false, .dimmable = true}; }
    Status write(const hal::LightLevel &l) override
    {
        const uint8_t now = l.on ? l.brightness : 0;
        if (now != said_) {
            said_ = now;
            if (on_shine) {
                on_shine(now);
            }
        }
        return {};
    }
    bool lent() const override { return true; }
    hal::Access access() const override { return switches.access.load(std::memory_order_acquire); }
    hal::Selftest selftest() override { return {true, "lamp: the program's own"}; }

    /** The node's boot is over: a lamp that shines is put out. */
    void boot_over() { static_cast<void>(write({.on = false})); }

private:
    uint8_t said_ = 0;
};

/** A vibration the program makes. All of it on the node's thread but the switches. */
class HostVibration final : public hal::HapticOutput
{
public:
    /** The program is asked to vibrate this strongly, 1 to 100, for so long as it is known now, or (0) to be still. */
    std::function<void(uint8_t level, uint32_t ms)> on_vibrate;
    Switches switches;

    Status init(Core &) override { return {}; }
    bool pwm() const override { return true; }
    Status write(uint16_t duty_permille) override
    {
        const uint8_t now = static_cast<uint8_t>(duty_permille / 10);
        if (now != said_) {
            said_ = now;
            say(now > 0 ? ms_ : 0);
        }
        return {};
    }
    void lasts(uint32_t ms) override
    {
        ms_ = ms;
        if (said_ > 0) {
            say(ms);  // on from one step into the next, or a tap whose length was changed
        }
    }
    bool lent() const override { return true; }
    hal::Access access() const override { return switches.access.load(std::memory_order_acquire); }
    hal::Selftest selftest() override { return {true, "vibration: the program's own"}; }

    /** The node's boot is over: a vibration that runs is ended. */
    void boot_over() { static_cast<void>(write(0)); }

private:
    void say(uint32_t ms)
    {
        if (on_vibrate) {
            on_vibrate(said_, ms);
        }
    }
    uint8_t said_ = 0;
    uint32_t ms_ = 0;
};

/**
 * A screen of the program's (design screen-s1): it draws, or has the hub's page draw, and says from its threads how a
 * `show` went and what is there now. ScreenService (screen_service.hpp) is what the hub sees of it.
 */
class HostScreen
{
public:
    static constexpr size_t kWordsMax = 96;    // bytes: fr.display's `shown`
    static constexpr size_t kAnswersMax = 16;  // a program that answers more often than it is asked loses its oldest ones

    struct Showing {
        fr_node_show_what what = FR_NODE_SHOW_CLOCK;
        std::string words;
        bool operator==(const Showing &) const = default;
    };
    struct Answer {
        uint32_t ref;
        fr_node_showed_how how;
    };

    HostScreen(uint16_t width, uint16_t height) : width(width), height(height) {}

    /** The program is asked to put this up, and to be this bright. The node's thread. Empty: it cannot. */
    std::function<void(const fr_node_show &)> on_show;
    std::function<void(uint8_t level)> on_brightness;
    Switches switches;
    const uint16_t width;
    const uint16_t height;
    /** 1 to 255, as the hub asked last; 255 before that. The node's thread. It outlives a boot, as what is shown does. */
    uint8_t brightness = 255;

    /** Any thread: what is there now. False for something no screen shows. */
    bool set(fr_node_show_what what, const char *words)
    {
        if (static_cast<unsigned>(what) > FR_NODE_SHOW_WIDGET || static_cast<unsigned>(what) == FR_NODE_SHOW_PAGE + 1) {
            return false;
        }
        Showing now{what, begin_of(words != nullptr ? words : "")};
        const std::lock_guard g(mu_);
        if (now == showing_) {
            return false;
        }
        showing_ = std::move(now);
        return true;
    }
    Showing showing() const
    {
        const std::lock_guard g(mu_);
        return showing_;
    }
    /** Any thread: how the show with this `ref` went. False when nobody asked. */
    bool answer(uint32_t ref, fr_node_showed_how how)
    {
        if (ref == 0 || static_cast<unsigned>(how) > FR_NODE_SHOWED_INVALID) {
            return false;
        }
        const std::lock_guard g(mu_);
        if (answers_.size() == kAnswersMax) {
            answers_.pop_front();
        }
        answers_.push_back({ref, how});
        return true;
    }
    /** The answers since the last look, the oldest first. */
    std::deque<Answer> take_answers()
    {
        const std::lock_guard g(mu_);
        return std::exchange(answers_, {});
    }

    /** The node's boot is over: whoever waited for an answer is gone. What is on the screen stays: the page draws it. */
    void boot_over() { static_cast<void>(take_answers()); }

private:
    /** What of it fits, no character cut in two. */
    static std::string begin_of(std::string_view words)
    {
        size_t n = std::min(words.size(), kWordsMax);
        while (n > 0 && n < words.size() && (static_cast<uint8_t>(words[n]) & 0xC0) == 0x80) {
            --n;
        }
        return std::string(words.substr(0, n));
    }

    mutable std::mutex mu_;
    Showing showing_;
    std::deque<Answer> answers_;
};

}  // namespace fr::embed
