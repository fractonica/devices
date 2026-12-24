// A Fractonica node inside another program (design unify-u1-stage3 D8): the program becomes a device of the fleet,
// with an address, an alias, presence, `fr.node` and, when it has one, its battery. A C interface, for Swift and
// anything else that can call C; nothing of C++ or of the envelope shows. The package is devices/Package.swift
// (product FractonicaNodeCore), the guide firmware/components/fr_embed/README.md.
//
// It also lends the fleet its cameras, its microphone, its sensors, a button, a lamp, its vibration (design phone-p1 D2,
// D3) and its screen (design screen-s1): the program says what it has in a table of instruments, is asked to run them, and
// hands over pictures, samples and presses. The node does the rest as a board does: the streams to the hub, their pace,
// their counters, how they end, what makes a long press, a lamp's blinking, a vibration's patterns.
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
    FR_NODE_BUTTON = 3,      // fr.button: something the person presses
    FR_NODE_SENSOR = 4,      // fr.sensor: a few numbers measured together
    FR_NODE_LAMP = 5,        // fr.led: a light that shines, brighter or weaker, one colour
    FR_NODE_VIBRATION = 6,   // fr.haptic: the device shakes, stronger or weaker
    FR_NODE_SCREEN = 7,      // fr.display: a screen that can show anything: the hub's own page draws it (one a node)
} fr_node_kind;

/** Whether the fleet may use an instrument now. */
typedef enum {
    FR_NODE_OPEN = 0,   // it may
    FR_NODE_OFF = 1,    // the person switched it off: the hub shows OFF ON THE PHONE, and a stream that runs is stopped
    FR_NODE_TAKEN = 2,  // the program needs it itself for a while: a stream that runs is interrupted, and comes back
                        // Either way a lamp goes out and a vibration ends, and neither comes back by itself. A screen
                        // is told nothing more; what the hub has on it, the program takes away.
} fr_node_access;

/** A picture's size: how many pixels, not which way up. HD from a phone held upright is 720 wide and 1280 high. */
typedef enum {
    FR_NODE_SIZE_VGA = 1,  // 640 x 480
    FR_NODE_SIZE_HD = 6,   // 1280 x 720
    FR_NODE_SIZE_FHD = 7,  // 1920 x 1080
} fr_node_size;

/**
 * What a channel of a sensor measures, and so the unit of its numbers, which are whole ones: a smaller unit, never a
 * fraction. FR_NODE_NO_VALUE stands for a value the device cannot say now.
 */
typedef enum {
    FR_NODE_NUMBER = 0,          // no unit
    FR_NODE_ACCELERATION = 1,    // mm/s2, gravity included: a phone lying on its back reads -9807 along z
    FR_NODE_TURN_RATE = 2,       // thousandths of a degree a second
    FR_NODE_ANGLE = 3,           // thousandths of a degree
    FR_NODE_MAGNETIC_FIELD = 4,  // nT
    FR_NODE_PRESSURE = 5,        // mPa (1013 hPa is 101300000)
    FR_NODE_LENGTH = 6,          // mm
    FR_NODE_POSITION = 7,        // latitude or longitude, 1e-7 degree
    FR_NODE_SPEED = 8,           // mm/s
    FR_NODE_ILLUMINANCE = 9,     // mlx (a lit room is some 200000)
    FR_NODE_NEAR = 10,           // 1: something is close, 0: nothing is
    FR_NODE_TEMPERATURE = 11,    // thousandths of a degree Celsius
    FR_NODE_HUMIDITY = 12,       // thousandths of a per cent, relative
} fr_node_quantity;

#define FR_NODE_NO_VALUE INT32_MIN

/** What is on a screen, in the numbers and with the words the hub's page has for it (docs/spec/13-clients.md §13.13). */
typedef enum {
    FR_NODE_SHOW_CLOCK = 0,   // `clock`: the Fractonica clock, there when nothing else is
    FR_NODE_SHOW_TEXT = 1,    // `text`
    FR_NODE_SHOW_IMAGE = 2,   // `image`
    FR_NODE_SHOW_VIDEO = 3,   // `video`
    FR_NODE_SHOW_SOUND = 4,   // `sound`
    FR_NODE_SHOW_VIEW = 5,    // `view`: another board, live
    FR_NODE_SHOW_PAGE = 6,    // `page`
    FR_NODE_SHOW_WIDGET = 8,  // `widget`: it lies over the rest, and show_id 0 takes it away
} fr_node_show_what;

/** How a thing to show went. Anything but UP: what was there before is still there. */
typedef enum {
    FR_NODE_SHOWED_UP = 0,           // `up`: it is on the screen
    FR_NODE_SHOWED_UNSUPPORTED = 1,  // `unsupported`: the page cannot draw it
    FR_NODE_SHOWED_BUSY = 2,         // `busy`: not now
    FR_NODE_SHOWED_FAILED = 3,       // `failed`
    FR_NODE_SHOWED_NOT_FOUND = 4,    // `not_found`: the hub does not have it any more
    FR_NODE_SHOWED_INVALID = 5,      // `invalid_args`
} fr_node_showed_how;

typedef struct {
    /** As an instrument's name; all of a sensor's with a space between them are at most 127 bytes. */
    const char *name;
    fr_node_quantity quantity;
} fr_node_channel;

/**
 * One instrument. Its place in the table is its number in every call and callback below, and stands for its port: keep
 * the order from one version of the program to the next, and add new ones at the end.
 */
typedef struct {
    fr_node_kind kind;
    /** Its name in the hub, on the command line and on the pages: `back`, `front`, `mic`. 1 to 15 of a-z, 0-9 and _, a
     * letter first. */
    const char *name;
    /** What fr_node_set_access() would say at the start. What the person has to allow first (a camera, the microphone, the
     * place) starts off until they say so. A button has no access: what is switched off is not pressed. */
    fr_node_access access;
    /** Cameras: the size a stream gets that asks for none, and the largest one (0: HD, and the same). */
    fr_node_size size;
    fr_node_size max_size;
    /** Microphones: the rate a stream gets that asks for none, and the highest one (0: 48000, and the same). One of
     * 8000, 16000, 22050, 32000, 44100 and 48000. */
    uint32_t sample_hz;
    uint32_t max_sample_hz;
    /** Sensors: 1 to 16 channels, the numbers of each sample in this order, copied by fr_node_start(). */
    const fr_node_channel *channels;
    size_t channel_count;
    /** Sensors: the most samples a second it gives (0: 1), and what a stream gets that asks for no rate (0: 50, or
     * max_rate_hz when that is less). */
    uint16_t max_rate_hz;
    uint16_t rate_hz;
    /** Sensors: true: it tells nothing by itself. It is asked to measure only when somebody reads it or streams it, and the
     * hub keeps none of its values. For what is nobody's business until it is asked: where the phone is. */
    bool quiet;
    /** The screen: its size in points, held upright. */
    uint16_t width;
    uint16_t height;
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

/** What the node wants of a sensor now. */
typedef struct {
    /** A stream takes every sample: somebody watches or records it. */
    bool streaming;
    /** Samples a second to hand over from now on; 0: none, the sensor can rest. */
    uint16_t rate_hz;
} fr_node_sensor_wish;

/** Something to put on the screen. The strings are there during the callback only, and never NULL. */
typedef struct {
    /** What fr_node_showed() answers under. 0: nobody asks how it went. */
    uint32_t ref;
    fr_node_show_what what;
    /** The words of a text, an address, the clock's face, or the name of the thing. */
    const char *text;
    /** 0xRRGGBB, for a text. */
    uint32_t color;
    const char *emoji;
    /** How long, then the clock; 0: until the next. The page counts it. */
    uint32_t for_ms;
    /** The hub's number for it; 0: none. */
    uint32_t show_id;
} fr_node_show;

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

    /** The instruments, 14 at most, 2 microphones among them. NULL and 0: none. */
    const fr_node_instrument *instruments;
    size_t instrument_count;
    /**
     * Run this camera so from now on, or let it rest. It comes at a stream's start, at its end, and in between when the
     * stream asks for less because the network is slow (fr_node_set_hot() has it ask for less too).
     */
    void (*on_camera)(void *ctx, size_t instrument, const fr_node_camera_wish *wish);
    /** Run this microphone at this rate and hand its sound over, or (0) let it rest. */
    void (*on_microphone)(void *ctx, size_t instrument, uint32_t sample_hz);
    /**
     * Measure this often from now on. Between streams a sensor that is not `quiet` is asked for 1 a second, so the hub's
     * overview is never old; a quiet one for 0, and for 1 during 15 s after somebody read it.
     */
    void (*on_sensor)(void *ctx, size_t instrument, const fr_node_sensor_wish *wish);
    /**
     * Shine this brightly from now on, 1 to 255, or (0) not at all. Called at each change only; a blink is a change each
     * time, as little as 10 ms apart. The lamp starts dark. It is put out by the hub, by its switch, by
     * fr_node_stop_stream(), 10 s after the hub fell silent, and at the latest when the node stops.
     */
    void (*on_lamp)(void *ctx, size_t instrument, uint8_t brightness);
    /**
     * Vibrate this strongly from now on, 1 to 100, or (0) be still. `ms` is how long this is to last, 1 to 10000, for a
     * device that has to know it before it begins, or that can only tap: 0 comes when it is over, and may come sooner.
     * Another call before that, of the same strength too, replaces it. A pattern is one call for each step and each pause
     * of it. It ends as a lamp goes out.
     */
    void (*on_vibration)(void *ctx, size_t instrument, uint8_t level, uint32_t ms);
    /**
     * Put this on the screen: hand it to the hub's page as it is, and say with fr_node_showed() how that went, within 10 s.
     * While the page is not there yet, keep it. It comes only while the screen's access is FR_NODE_OPEN; at every other
     * time the hub is told no. NULL: at every time.
     */
    void (*on_show)(void *ctx, size_t instrument, const fr_node_show *show);
    /** The screen's brightness from now on, 1 to 255 of what it can. Only what lies on the screen for the hub is to follow it.
     * It comes while the access is FR_NODE_OPEN, and may come twice with the same number. */
    void (*on_brightness)(void *ctx, size_t instrument, uint8_t level);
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

/**
 * A sensor's sample: a number for each of its channels, in their order, taken `age_us` ago. One thread at a time, any.
 * What the device gives a little faster or slower than asked is taken as it comes. A sensor that only knows changes
 * (something close to the screen) gives one when it is asked to begin and one at each change. False when none is wanted now.
 */
bool fr_node_give_sample(fr_node *node, size_t instrument, const int32_t *values, size_t count, uint32_t age_us);

/** A button goes down, or up. Any thread. The node tells the hub at once, and makes clicks and long presses of it. */
void fr_node_set_pressed(fr_node *node, size_t instrument, bool pressed);

/** How the show with this `ref` went (fr_node_show). Any thread. */
void fr_node_showed(fr_node *node, size_t instrument, uint32_t ref, fr_node_showed_how how);

/** What is on the screen now, whenever that changes, by a show or by itself (its time was up, a widget was answered), and
 * the words for it: at most 96 bytes are kept. NULL: none. Any thread. It starts as the clock. Say this before
 * fr_node_showed(), so that whoever hears that a thing is up finds it there. */
void fr_node_set_showing(fr_node *node, size_t instrument, fr_node_show_what what, const char *words);

/** The switch of an instrument, or the program taking it for itself and giving it back. Any thread. A stream that may
 * not go on ends at once: wait for on_camera or on_microphone to say so before the camera is used for something else. A
 * lamp that shines and a vibration that runs are ended the same way, by on_lamp and on_vibration with 0. */
void fr_node_set_access(fr_node *node, size_t instrument, fr_node_access access);

/** STOP, pressed by the person: ends what streams from this instrument, for everybody who watches; puts a lamp out, ends
 * a vibration. The hub does not start it again by itself; somebody there has to. Nothing for a screen: what a person puts
 * away there, fr_node_set_showing() says. Any thread. */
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
