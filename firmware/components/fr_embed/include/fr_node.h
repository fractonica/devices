// A Fractonica node inside another program (design unify-u1-stage3 D8): the program becomes a device of the fleet,
// with an address, an alias, presence, `fr.node` and, when it has one, its battery. A C interface, for Swift and
// anything else that can call C; nothing of C++ or of the envelope shows. The package is devices/Package.swift
// (product FractonicaNodeCore), the guide firmware/components/fr_embed/README.md.
//
// One node a process. It runs on a thread of its own, and every callback is called on that thread: hand the work to
// your own (a queue, an actor) and return. Never call fr_node_stop() from a callback.
#ifndef FR_NODE_H
#define FR_NODE_H

#include <stdbool.h>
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
 * Tells the hub why, ends the thread and frees the node. It returns within about half a second, and no callback runs
 * after it. From any thread but the node's; the next fr_node_start() is a new boot.
 */
void fr_node_stop(fr_node *node, fr_node_bye why);

#ifdef __cplusplus
}
#endif

#endif
