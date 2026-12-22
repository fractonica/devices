// How much a camera stream asks for while its path to the hub is slower than its camera (design phone-p1 D6). Told of
// every frame the stream takes, it counts those the source made and the path had no time for, and answers with a level:
// quality first, then the rate, then the size. Down within about a second, up one level at a time, and slower each time
// the level above turned out to be too much. IDF-free, no clock of its own: CameraService drives it on fr_stream.
#pragma once

#include <algorithm>
#include <cstdint>

#include "camera.hpp"  // generated fr::cap::CameraLess
#include "fr/base.hpp"
#include "fr/hal/camera.hpp"

namespace fr {

class CameraPace
{
public:
    /** 0: as asked. 1, 2: a coarser JPEG. 3: and 15 frames a second. 4: and half of each side. 5: and 8 a second. */
    static constexpr uint8_t kLevels = 6;
    /** What a device that is too warm asks for at most: the rate is what heats it. */
    static constexpr uint8_t kHotLevel = 3;
    /** Frames are judged this long at a time. */
    static constexpr TimeUs kWindowUs = 1'000'000;
    /** Windows without a loss worth the name before a climb is tried; twice as many after each climb that failed. */
    static constexpr uint32_t kClimbMin = 8;
    static constexpr uint32_t kClimbMax = 128;
    /** A step down this soon after a climb means that the climb failed. */
    static constexpr TimeUs kTrialUs = 5'000'000;

    /** A stream begins; `on`: it may ask for less by itself. */
    void begin(bool on)
    {
        *this = {};
        on_ = on;
    }
    bool on() const { return on_; }
    uint8_t level() const { return level_; }
    cap::CameraLess why() const
    {
        return level_ == 0 ? cap::CameraLess::none : by_heat_ ? cap::CameraLess::heat : cap::CameraLess::network;
    }

    /** The stream took a frame: the source's count of them (hal::Frame::made; 0: it does not count), and when. */
    void frame(uint32_t made, TimeUs now, bool hot)
    {
        if (!on_ || made == 0) {
            return;
        }
        floor_ = hot ? kHotLevel : 0;  // cool again: up level by level, as after a slow path
        if (level_ < floor_) {
            level_ = floor_;
            by_heat_ = true;
        }
        if (last_made_ == 0 || made <= last_made_) {
            last_made_ = made;
            window_at_ = now;
            made_ = taken_ = 0;
            return;
        }
        made_ += made - last_made_;
        last_made_ = made;
        ++taken_;
        if (now - window_at_ < kWindowUs) {
            return;
        }
        const uint32_t all = made_;
        const uint32_t lost = made_ - taken_;
        window_at_ = now;
        made_ = taken_ = 0;
        if (settle_) {
            settle_ = false;  // the frames under way when the level changed: they say nothing about the new one
            return;
        }
        judge(all, lost, now);
    }

    /** What the level leaves of the settings the stream was asked for. */
    hal::CameraSettings less_of(hal::CameraSettings s) const
    {
        if (level_ > 0) {
            s.quality = static_cast<uint8_t>(std::min<int>(63, s.quality + (level_ == 1 ? 6 : 14)));
        }
        s.max_fps = level_ >= 5 ? 8 : level_ >= 3 ? 15 : 0;
        s.half = level_ >= 4;
        return s;
    }

private:
    void judge(uint32_t all, uint32_t lost, TimeUs now)
    {
        const bool bad = lost * 4 > all;       // a quarter of them had no place on the path
        const bool worse = lost * 5 > all * 3;  // three in five
        if (bad) {
            good_ = good_ > 2 ? good_ - 2 : 0;
            // One bad second is a Wi-Fi that stood still for a moment. Two in a row, or a very bad one, is a slow path.
            if (worse || was_bad_) {
                if (climbed_at_ != 0 && now - climbed_at_ < kTrialUs) {
                    climb_ = std::min(climb_ * 2, kClimbMax);
                }
                climbed_at_ = 0;
                good_ = 0;
                by_heat_ = false;
                move(level_ + (worse ? 2 : 1));
                return;
            }
        } else if (lost * 20 <= all) {
            ++good_;  // hardly any lost; one in twenty and more is all that this level leaves room for
        }
        was_bad_ = bad;
        if (climbed_at_ != 0 && now - climbed_at_ >= 4 * kTrialUs) {
            climbed_at_ = 0;
            climb_ = kClimbMin;  // the climb held
        }
        if (level_ > floor_ && good_ >= climb_) {
            good_ = 0;
            climbed_at_ = now;
            move(level_ - 1);
        }
    }
    void move(int to)
    {
        const auto next = static_cast<uint8_t>(std::clamp(to, static_cast<int>(floor_), kLevels - 1));
        settle_ = next != level_;
        was_bad_ = false;
        level_ = next;
    }

    bool on_ = false;
    bool settle_ = false;
    bool was_bad_ = false;
    bool by_heat_ = false;
    uint8_t level_ = 0;
    uint8_t floor_ = 0;
    uint32_t last_made_ = 0;
    uint32_t made_ = 0;   // in this window
    uint32_t taken_ = 0;
    uint32_t good_ = 0;   // windows that speak for a climb
    uint32_t climb_ = kClimbMin;
    TimeUs window_at_ = 0;
    TimeUs climbed_at_ = 0;
};

}  // namespace fr
