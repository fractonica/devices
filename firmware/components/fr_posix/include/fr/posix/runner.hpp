// The node's one thread (design uno-q-host §2.5 step 2): poll() on the hub's TCP socket, the core's wake pipe and any
// descriptors the application adds, then the core's ready work, the worker's jobs and the application's turn hook,
// until SIGTERM or SIGINT (a BYE shutdown goes out first) or fr.node.reboot (exit code kExitRestart).
// A program that is more than its node (design unify-u1-stage3 D8: an app, fr_embed) calls loop() on a thread of its
// own instead of run(): no signal handler is touched, and request_stop() ends it from any thread.
#pragma once

#include <atomic>
#include <functional>
#include <vector>

#include "fr/net/net.hpp"
#include "fr/posix/core.hpp"
#include "fr/posix/device.hpp"
#include "fr/posix/links.hpp"
#include "fr/posix/store.hpp"

namespace fr::posix {

class Runner
{
public:
    Runner(PosixCore &core, InlineWorker &worker, net::Net &net, Device &device, TcpLink &tcp)
        : core_(core), worker_(worker), net_(net), device_(device), tcp_(tcp)
    {
        // Design multi-hub-m1: the stored hub list into the link, fr.node.hubs_set and hubs_get to it.
        device_.attach_hub_link(tcp_);
    }

    /** A descriptor to wait on; `on_ready` gets poll()'s revents on the Runner thread. */
    void watch(int fd, short events, std::function<void(short)> on_ready);
    /** Called once per loop turn, after the core ran (stores' retries, application housekeeping). */
    std::function<void()> each_turn;
    /** The longest poll() wait, so each_turn runs at least this often. */
    TimeUs max_wait_us = 100'000;

    /** Installs the SIGTERM/SIGINT handlers and loops; returns the process exit code. */
    int run();
    /** The loop alone, until request_stop() (0) or a restart was asked (kExitRestart); the BYE has gone out then. */
    int loop();
    /** Any thread: loop() ends within a turn, with this BYE (net::kByeSleep for a node that will be back). */
    void request_stop(uint8_t bye_reason = net::kByeShutdown)
    {
        bye_.store(bye_reason);
        stop_.store(true);
        wake();
    }
    /** Any thread: a loop turn now, so each_turn sees what the caller changed. */
    void wake()
    {
        core_.post([] {});
    }

private:
    struct Watch {
        int fd;
        short events;
        std::function<void(short)> on_ready;
    };

    void turn(int timeout_ms);
    /** A BYE on every session, given a moment to leave before the sockets close. */
    void leave(uint8_t bye_reason);

    PosixCore &core_;
    InlineWorker &worker_;
    net::Net &net_;
    Device &device_;
    TcpLink &tcp_;
    std::vector<Watch> watches_;
    std::atomic<bool> stop_{false};
    std::atomic<uint8_t> bye_{net::kByeShutdown};
};

}  // namespace fr::posix
