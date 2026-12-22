// A Fractonica node inside another program (design unify-u1-stage3 D8): the program becomes a device of the fleet,
// with an address, an alias, presence, `fr.node` and, when it has one, its battery. A C interface, for Swift and
// anything else that can call C; nothing of C++ or of the envelope shows. The package is devices/Package.swift
// (product FractonicaNodeCore), the guide firmware/components/fr_embed/README.md.
//
// It also lends the fleet its cameras and its microphone (design phone-p1 D3): the program says what it has in a table
// of instruments, is asked to run them, and hands over pictures and samples. The node does the rest as a board does:
// the streams to the hub, their pace, their counters, how they end.
//
// One node a process. It runs on threads of its own, and every callback is called on one of them: hand the work to
// your own (a queue, an actor) and return at once. Never call fr_node_stop() from a callback.
#ifndef FR_NODE_H
#define FR_NODE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** The charger as the program knows it (fr.battery's charger). */
typedef enum {
    FR_NODE_CHARGER_UNKNOWN = 0,
    FR_NODE_CHARGER_UNPLUGGED = 1,
    FR_NODE_CHARGER_CHARGING = 2,
    FR_NODE_CHARGER_CHARGED = 3,
} fr_node_charger;

/** Why the node goes: what the hub is told, and shows. */
typedef enum {
    FR_NODE_BYE_SHUTDOWN = 0,  // the program ends, or is a device no more
    FR_NODE_BYE_SLEEP = 3,     // it will be back: an app that leaves the screen
} fr_node_bye;

/** What an instrument is. */
typedef enum {
    FR_NODE_CAMERA = 1,      // fr.camera: JPEG pictures, live and single
    FR_NODE_MICROPHONE = 2,  // fr.audio_in: 16-bit sound, mono
} fr_node_kind;

/** Whether the fleet may use an instrument now. */
typedef enum {
    FR_NODE_OPEN = 0,   // it may
    FR_NODE_OFF = 1,    // the person switched it off: the hub shows OFF ON THE PHONE, and a stream that runs is stopped
    FR_NODE_TAKEN = 2,  // the program needs it itself for a while: a stream that runs is interrupted, and comes back
} fr_node_access;

/** A picture's size: how many pixels, not which way up. HD from a phone held upright is 720 wide and 1280 high. */
typedef enum {
    FR_NODE_SIZE_VGA = 1,  // 640 x 480
    FR_NODE_SIZE_HD = 6,   // 1280 x 720
    FR_NODE_SIZE_FHD = 7,  // 1920 x 1080
} fr_node_size;

/**
 * One instrument. Its place in the table is its number in every call and callback below, and stands for its port: keep
 * the order from one version of the program to the next, and add new ones at the end.
 */
typedef struct {
    fr_node_kind kind;
    /** Its name in the hub, on the command line and on the pages: `back`, `front`, `mic`. 1 to 15 of a-z, 0-9 and _, a
     * letter first. */
    const char *name;
    /** What fr_node_set_access() would say at the start. A camera and a microphone start off until the person says so. */
    fr_node_access access;
    /** Cameras: the size a stream gets that asks for none, and the largest one (0: HD, and the same). */
    fr_node_size size;
    fr_node_size max_size;
    /** Microphones: the rate a stream gets that asks for none, and the highest one (0: 48000, and the same). One of
     * 8000, 16000, 22050, 32000, 44100 and 48000. */
    uint32_t sample_hz;
    uint32_t max_sample_hz;
} fr_node_instrument;

/** What the node wants of a camera now. */
typedef struct {
    /** A stream takes its pictures. False: none does, the camera can rest (the rest of this struct says nothing). */
    bool running;
    /** The picture's sides. Which one is its width is yours to say: give it upright, as the device is held. */
    uint16_t long_side;
    uint16_t short_side;
    /** The JPEG encoder's quality, 1 to 100. */
    uint8_t quality;
    /** Pictures a second at most; 0: as many as the camera makes, 30 is plenty. */
    uint8_t max_fps;
} fr_node_camera_wish;

/**
 * What a node starts with. Zero it first (`fr_node_config()` in Swift). The strings are copied by fr_node_start().
 * device_id, addr, net, alias, alias_rev, epoch_floor, hub and hub_ip are the `node` object the hub answers at a
 * pairing and at `PUT /v1/me/node` (docs/spec/13-clients.md §13.10): ask again before every start.
 */
typedef struct {
    /** A folder of the node's own, made if it is missing: its boot counter, directory and bindings live there. */
    const char *data_dir;
    /** 12 hex digits, locally administered (the second one 2, 6, a or e): made at random once and kept. */
    const char *device_id;
    /** What it runs on and which app it is, as enrolled: `apple-iphone`, `fractonica`. */
    const char *board;
    const char *profile;
    /** The program's version. Another version is another firmware id in the hub. NULL: none. */
    const char *version;

    uint16_t addr;
    uint16_t net;
    const char *alias;
    uint32_t alias_rev;
    uint16_t epoch_floor;
    /** The hub's node port, `host` or `host:port` (7421 without one), and its IPv4 for when the name has no answer. */
    const char *hub;
    const char *hub_ip;
    /** Where the hub takes streams: `network.node_http_port` of `GET /v1` (docs/spec/13-clients.md §13.2). 0: 7422, where
     * every hub does unless it was told otherwise. */
    uint16_t http_port;

    /** Whether there is an instance `battery`, and what it says first. Without one the hub shows no battery. */
    bool has_battery;
    uint8_t battery_percent;
    fr_node_charger battery_charger;

    /** Passed to every callback. It must outlive fr_node_stop(). */
    void *ctx;
    /** `fr.node.identify`: something the person holding it can see or feel. NULL: nothing happens. */
    void (*on_identify)(void *ctx);
    /** The hub took the node in (true), or the session is over (false). Called at each change. */
    void (*on_link)(void *ctx, bool up);
    /** A line for a log. It may name the hub's host and address. */
    void (*on_log)(void *ctx, const char *line);

    /** The cameras and microphones, 8 at most. NULL and 0: none. */
    const fr_node_instrument *instruments;
    size_t instrument_count;
    /**
     * Run this camera so from now on, or let it rest. It comes at a stream's start, at its end, and in between when the
     * stream asks for less because the network is slow (fr_node_set_hot() has it ask for less too).
     */
    void (*on_camera)(void *ctx, size_t instrument, const fr_node_camera_wish *wish);
    /** Run this microphone at this rate and hand its sound over, or (0) let it rest. */
    void (*on_microphone)(void *ctx, size_t instrument, uint32_t sample_hz);
} fr_node_config;

typedef struct fr_node fr_node;

/**
 * Starts the node; it connects by itself and keeps trying. NULL when the configuration cannot be a node's or this
 * process has a node already; on_log says why (on the caller's thread).
 */
fr_node *fr_node_start(const fr_node_config *config);

/** The battery now, from any thread: only a change is sent. Nothing happens without has_battery. */
void fr_node_set_battery(fr_node *node, uint8_t percent, fr_node_charger charger);

/**
 * A camera's picture, a whole JPEG, upright, taken `age_us` ago. It is copied. Only the newest one is kept for the
 * stream: hand over each one as it comes, and never queue them. Any thread; false when no stream wants it.
 */
bool fr_node_give_picture(fr_node *node, size_t instrument, const uint8_t *jpeg, size_t length, uint32_t age_us);

/**
 * Sound from a microphone at the rate on_microphone asked for, in order, one thread at a time. It is copied. False when
 * nothing listens. Up to half a second of it waits; what comes on top is lost, and is silence in the stream.
 */
bool fr_node_give_sound(fr_node *node, size_t instrument, const int16_t *samples, size_t count);

/** The switch of an instrument, or the program taking it for itself and giving it back. Any thread. A stream that may
 * not go on ends at once: wait for on_camera or on_microphone to say so before the camera is used for something else. */
void fr_node_set_access(fr_node *node, size_t instrument, fr_node_access access);

/** STOP, pressed by the person: ends what streams from this instrument, for everybody who watches. The hub does not
 * start it again by itself; somebody there has to. Any thread. */
void fr_node_stop_stream(fr_node *node, size_t instrument);

/** The device is too warm for what it does (true), or no longer. Cameras are asked for less, and the hub says why. */
void fr_node_set_hot(fr_node *node, bool hot);

/**
 * Tells the hub why, ends the threads and frees the node. It returns within about half a second (three when the network
 * hangs in the middle of a stream), and no callback runs after it. From any thread but the node's; the next
 * fr_node_start() is a new boot.
 */
void fr_node_stop(fr_node *node, fr_node_bye why);

#ifdef __cplusplus
}
#endif

#endif
