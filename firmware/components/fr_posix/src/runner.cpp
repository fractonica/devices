#include "fr/posix/runner.hpp"

#include <poll.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <csignal>

namespace fr::posix {

namespace {

std::atomic<bool> g_stop{false};  // a signal's (run() alone installs the handlers)

extern "C" void on_signal(int)
{
    g_stop.store(true);
}

}  // namespace

void Runner::watch(int fd, short events, std::function<void(short)> on_ready)
{
    watches_.push_back({fd, events, std::move(on_ready)});
}

void Runner::turn(int timeout_ms)
{
    std::vector<pollfd> fds;
    fds.push_back({core_.wake_fd(), POLLIN, 0});
    fds.push_back({tcp_.fd(), tcp_.events(), 0});
    for (const Watch &w : watches_) {
        fds.push_back({w.fd, w.events, 0});
    }
    if (::poll(fds.data(), fds.size(), timeout_ms) < 0 && errno != EINTR) {
        return;
    }
    if (fds[0].revents != 0) {
        core_.drain_wake();
    }
    if (fds[1].fd >= 0 && fds[1].revents != 0) {
        tcp_.on_events(fds[1].revents);
        core_.run_ready();
    }
    for (size_t i = 0; i < watches_.size(); ++i) {
        if (fds[i + 2].revents != 0) {
            watches_[i].on_ready(fds[i + 2].revents);
            core_.run_ready();
        }
    }
}

void Runner::leave(uint8_t bye_reason)
{
    const bool said = net_.hub_link();
    net_.bye(bye_reason);
    const TimeUs until = core_.now() + (said ? 200'000 : 0);
    while (core_.now() < until) {
        core_.run_ready();
        turn(10);
    }
}

int Runner::run()
{
    struct sigaction sa {};
    sa.sa_handler = on_signal;
    sigemptyset(&sa.sa_mask);  // a macro on Darwin: no `::`
    ::sigaction(SIGTERM, &sa, nullptr);
    ::sigaction(SIGINT, &sa, nullptr);
    ::signal(SIGPIPE, SIG_IGN);
    return loop();
}

int Runner::loop()
{
    while (!g_stop.load() && !stop_.load()) {
        tcp_.poll();
        core_.run_ready();
        while (worker_.run_one()) {
            core_.run_ready();
        }
        if (each_turn) {
            each_turn();
            core_.run_ready();
        }
        if (device_.restart_requested()) {
            leave(device_.restart_bye());  // reboot, or what asked for the restart
            return kExitRestart;
        }
        const TimeUs now = core_.now();
        const TimeUs next = std::min({core_.next_deadline(), tcp_.next_deadline(), now + max_wait_us});
        turn(static_cast<int>(std::max<TimeUs>(0, (next - now + 999) / 1000)));
    }
    leave(bye_.load());  // shutdown unless request_stop() said another
    return 0;
}

}  // namespace fr::posix
