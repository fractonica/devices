// L2 sensor service (spec 07 §7.7-7.8; design phone-p1 D2): fr.sensor over any hal::SensorSource. Host-buildable.
#pragma once

#include <atomic>
#include <cstdint>
#include <expected>

#include "fr/base.hpp"
#include "fr/core/core.hpp"
#include "fr/hal/sensor.hpp"
#include "fr/stream/stream.hpp"
#include "sensor.hpp"  // generated fr::cap::Sensor

namespace fr::ota {
class HttpPost;
}

namespace fr {

/** The block of an smp1 stream (one HTTP chunk; @fractonica/sdk wire.ts), all integers little-endian:
 *   block  := seq u32 | first_index u32 | channels u8 | reserved u8[3] (0) | sample*
 *   sample := t_us u32 | value i32[channels] */
inline constexpr size_t kSampleBlockHeadBytes = 12;

/**
 * Three contexts, which meet under one short lock and in atomics:
 *   - the source's task: on_sample keeps the newest sample and, while a stream collects, puts it into the ring (full:
 *     dropped, a gap in the index);
 *   - fr_stream (Engine::add_stream): connects, sends a block every kBlockMs or when kBlockSamples wait, and reads the
 *     hub's answer, in slices of kSendSliceMs as fr.csi does;
 *   - the core task: the commands, the source's rate, and one timer that reports `values` and collects a stream's end.
 *
 * What the source is asked for (hal::SensorSource::run), said again only when it changes:
 *   a stream runs    its rate, streaming
 *   none does        kIdleHz, so `values` is never old; an instance that is quiet (idle_ms 0) rests, but for kReadUs
 *                    after a `read`
 *   access not open  rest
 *
 * `values` goes out at most every idle_ms and only when a channel moved by its quantity's deadband (moved()): a phone on
 * a table is silent. A channel that gains or loses its value, and any change of a `near` channel, goes out at once.
 *
 * stream_start: BUSY while a stream runs or access is taken, UNSUPPORTED while it is off, INVALID_ARGS for rate 0; a rate
 * above max_hz is max_hz. The stream's index 0 is the first sample once the hub took the connection. stream_ended
 * {stream_id, reason, samples (the index the stream reached), dropped (of those, the ones never sent)}; after net_lost
 * both count up to the last block sent. access_changed() and stop_here() as fr.audio_in's.
 */
class SensorService final : public cap::Sensor, private hal::SensorSink, private stream::Worker
{
public:
    /** Samples that wait for the connection: 2.5 s at 100 Hz. The ring is there while a stream runs. */
    static constexpr size_t kRingSamples = 256;
    /** A block goes out this long after its first sample came, or at this many. */
    static constexpr uint32_t kBlockMs = 50;
    static constexpr size_t kBlockSamples = 32;
    static constexpr uint32_t kSendSliceMs = 20;
    static constexpr uint32_t kStallMs = 3000;
    static constexpr uint16_t kIdleHz = 1;
    /** A `read` keeps a quiet source measuring for this long, and takes a sample at most kFreshUs old. */
    static constexpr TimeUs kReadUs = 15'000'000;
    static constexpr TimeUs kFreshUs = 10'000'000;
    /** The core timer: while a stream runs, and else. */
    static constexpr uint32_t kStreamPollUs = 50'000;
    static constexpr uint32_t kIdlePollUs = 200'000;

    SensorService(hal::SensorSource &src, const cap::SensorConfig &cfg);
    ~SensorService();
    SensorService(const SensorService &) = delete;
    SensorService &operator=(const SensorService &) = delete;

    /** The channels checked (1 to 16, names that fit), the source's init, and its first rate. */
    Status init(Core &core);
    hal::Selftest selftest();
    /** The source's access() changed. Core task. */
    void access_changed();
    /** Ends the running stream, if any, for the person who holds the device. Core task. */
    void stop_here();

    std::expected<cap::SensorReadResult, Err> read() override;
    std::expected<cap::SensorStreamStartResult, Err> stream_start(const cap::SensorStreamStartArgs &args) override;
    Status stream_stop(const cap::SensorStreamStopArgs &args) override;
    fr::proto::Array<int32_t, 16> values() const override { return values_; }
    std::string_view names() const override { return names_; }
    fr::proto::Array<cap::SensorQuantity, 16> quantities() const override { return quantities_; }
    bool streaming() const override { return streaming_; }
    cap::SensorAccess access() const override { return access_; }
    cap::SensorTraits traits() const override;

    /** The newest stream's hub answer (0: none). */
    int last_status() const { return last_status_.load(std::memory_order_relaxed); }

private:
    enum class StreamState : uint8_t { idle, connecting, streaming, answering };
    struct Newest {
        TimeUs at = 0;
        bool has = false;
        int32_t v[hal::kSensorChannelsMax] = {};
    };

    void on_sample(TimeUs at, std::span<const int32_t> values) override;
    bool stream_pass() override;

    // core task
    void on_timer();
    void arm();
    /** Asks the source for what it should do now; a failure is a running stream's end. */
    void drive();
    Status may_use() const;
    void tell_access();
    void tell_values(TimeUs now);
    bool moved(size_t channel, int32_t was, int32_t is) const;
    Newest newest() const;

    // fr_stream
    void begin_stream(uint32_t gen, TimeUs now);
    bool stream_step(TimeUs now);
    /** Puts the oldest samples of the ring without a gap between them into the block. */
    size_t fill_block();
    void end_stream(cap::SensorStreamEndReason why, uint32_t samples);
    ota::HttpPost &post();

    size_t sample_bytes() const { return 4 + 4 * channels_; }

    hal::SensorSource &src_;
    const cap::SensorConfig cfg_;
    Core *core_ = nullptr;
    Timer *timer_ = nullptr;
    void *lock_ = nullptr;
    bool ready_ = false;
    size_t channels_ = 0;
    char names_[128] = {};
    fr::proto::Array<cap::SensorQuantity, 16> quantities_{};

    // ---- core task ----
    fr::proto::Array<int32_t, 16> values_{};
    TimeUs told_at_ = 0;
    bool streaming_ = false;
    uint32_t stream_id_ = 0;
    uint16_t stream_hz_ = 0;
    uint32_t gen_ = 0;
    cap::SensorAccess access_ = cap::SensorAccess::open;
    TimeUs read_until_ = 0;  // a quiet source measures until then
    int32_t asked_hz_ = -1;  // of the source; -1: nothing yet
    bool asked_streaming_ = false;
    char device_[13] = {};

    // ---- core -> fr_stream: the job, published by req_gen_ (release) ----
    std::atomic<uint32_t> req_id_{0};
    std::atomic<uint32_t> req_seconds_{0};
    std::atomic<uint32_t> req_ip_{0};  // 0: no endpoint
    std::atomic<uint32_t> req_port_{0};
    std::atomic<uint32_t> req_gen_{0};
    std::atomic<uint8_t> stop_reason_{0};
    std::atomic<uint32_t> stop_gen_{0};

    // ---- under lock_ ----
    Newest newest_;
    uint8_t *ring_ = nullptr;  // kRingSamples of {index u32, t_us u32, values}, while a stream collects
    size_t ring_at_ = 0;
    size_t ring_len_ = 0;
    uint32_t offered_ = 0;  // samples since the stream's index 0
    bool collecting_ = false;

    // ---- fr_stream -> core: published by end_gen_ (release) ----
    std::atomic<uint8_t> end_reason_{0};
    std::atomic<uint32_t> end_samples_{0};
    std::atomic<uint32_t> end_dropped_{0};
    std::atomic<uint32_t> end_gen_{0};
    std::atomic<int> last_status_{0};

    // ---- fr_stream only ----
    StreamState st_ = StreamState::idle;
    uint32_t st_gen_ = 0;
    uint8_t *block_ = nullptr;
    uint32_t seq_ = 0;
    uint32_t sent_ = 0;      // samples sent
    uint32_t sent_end_ = 0;  // the index after the last one sent
    uint32_t block_count_ = 0;  // in flight
    uint32_t block_end_ = 0;
    TimeUs last_block_ = 0;
    TimeUs deadline_ = 0;  // 0: until stream_stop
    bool finishing_ = false;
    cap::SensorStreamEndReason finish_reason_ = cap::SensorStreamEndReason::stopped;
    uint32_t end_index_ = 0;
    // fr_ota's HttpPost, built in here by the constructor (fr_core requires fr_ota privately; see AudioInService).
    alignas(8) unsigned char post_store_[1024];
};

}  // namespace fr
