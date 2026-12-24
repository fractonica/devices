// A hub on a real loopback socket for the POSIX runtime's tests (posix_links_test.cpp, posix_runner_test.cpp).
#pragma once

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <span>
#include <map>
#include <string>
#include <vector>

#include "tests/net_fakes.hpp"

namespace frt {

namespace wire = fr::wire;
namespace proto = fr::proto;
using fr::TimeUs;

/** A hub as far as a node's TCP link needs one: it accepts, WELCOMEs each HELLO and sends a HEARTBEAT every 200 ms. */
class MiniHub
{
public:
    MiniHub(uint16_t node_addr, uint16_t net, uint16_t epoch) : sim_(node_addr, net) { sim_.epoch = epoch; }
    ~MiniHub() { stop(); }

    bool start(uint16_t port = 0)
    {
        lfd_ = ::socket(AF_INET, SOCK_STREAM, 0);
        const int one = 1;
        ::setsockopt(lfd_, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        a.sin_port = htons(port);
        if (::bind(lfd_, reinterpret_cast<sockaddr *>(&a), sizeof(a)) != 0 || ::listen(lfd_, 8) != 0) {
            ::close(lfd_);
            lfd_ = -1;
            return false;
        }
        socklen_t len = sizeof(a);
        ::getsockname(lfd_, reinterpret_cast<sockaddr *>(&a), &len);
        port_ = ntohs(a.sin_port);
        ::fcntl(lfd_, F_SETFL, ::fcntl(lfd_, F_GETFL, 0) | O_NONBLOCK);
        // UDP on the same port, as a hub has it (05 §5.12.2): what comes is counted and not echoed.
        ufd_ = ::socket(AF_INET, SOCK_DGRAM, 0);
        ::fcntl(ufd_, F_SETFL, ::fcntl(ufd_, F_GETFL, 0) | O_NONBLOCK);
        if (::bind(ufd_, reinterpret_cast<sockaddr *>(&a), sizeof(a)) != 0) {
            stop();
            return false;
        }
        return true;
    }
    /** The hub goes away: its listener and every connection close. */
    void stop()
    {
        for (const int fd : conns_) {
            ::close(fd);
        }
        conns_.clear();
        if (lfd_ >= 0) {
            ::close(lfd_);
            lfd_ = -1;
        }
        if (ufd_ >= 0) {
            ::close(ufd_);
            ufd_ = -1;
        }
    }
    uint16_t port() const { return port_; }
    std::string name() const { return "127.0.0.1:" + std::to_string(port_); }
    /** Connections accepted so far, and HELLOs answered. */
    int accepted = 0;
    int welcomed = 0;
    /** The reasons of the BYEs it heard (spec 05: 0 shutdown, 1 reboot, 3 sleep). */
    std::vector<uint8_t> byes;
    /** Every envelope that came over TCP, in order. */
    struct Heard {
        uint8_t cls, kind, port;
        std::vector<uint8_t> body;
        uint8_t status = 0;  // of a RESULT
    };
    std::vector<Heard> heard;
    /** A CMD to the node, on every connection there is. */
    void command(uint8_t to_port, uint8_t kind, std::span<const uint8_t> args = {})
    {
        for (const int fd : conns_) {
            send(fd, sim_.cmd(to_port, kind, args));
        }
    }
    /** HEARTBEATs that came over UDP: the udp_ok probe (05 §5.10). */
    int udp_heartbeats = 0;
    /** false: it accepts connections and says nothing (a hub that does not take the board). */
    bool welcomes = true;

    void poll(TimeUs now)
    {
        if (lfd_ < 0) {
            return;
        }
        for (;;) {
            const int fd = ::accept(lfd_, nullptr, nullptr);
            if (fd < 0) {
                break;
            }
            ::fcntl(fd, F_SETFL, ::fcntl(fd, F_GETFL, 0) | O_NONBLOCK);
            conns_.push_back(fd);
            ++accepted;
        }
        uint8_t dgram[2048];
        for (ssize_t n = 0; (n = ::recv(ufd_, dgram, sizeof(dgram), 0)) > 0;) {
            const auto e = wire::unpack_envelope(std::span<const uint8_t>(dgram, static_cast<size_t>(n)));
            if (e && e->header.cls == wire::kClsPresence && e->header.kind == proto::kKindPresenceHeartbeat) {
                ++udp_heartbeats;
            }
        }
        for (size_t i = 0; i < conns_.size();) {
            uint8_t chunk[2048];
            const ssize_t n = ::recv(conns_[i], chunk, sizeof(chunk), 0);
            if (n == 0) {
                ::close(conns_[i]);
                in_.erase(conns_[i]);
                conns_.erase(conns_.begin() + static_cast<long>(i));
                continue;
            }
            std::vector<uint8_t> &buf = in_[conns_[i]];
            if (n > 0) {
                buf.insert(buf.end(), chunk, chunk + n);
            }
            // The node's HELLO is answered and its BYE noted; everything else is only kept in `heard`.
            while (buf.size() >= 2) {
                const size_t len = buf[0] | static_cast<size_t>(buf[1]) << 8;
                if (buf.size() < 2 + len) {
                    break;
                }
                const std::vector<uint8_t> env(buf.begin() + 2, buf.begin() + 2 + static_cast<long>(len));
                buf.erase(buf.begin(), buf.begin() + 2 + static_cast<long>(len));
                const auto e = wire::unpack_envelope(env);
                if (!e) {
                    continue;
                }
                heard.push_back({e->header.cls, e->header.kind, e->header.port, {e->body.begin(), e->body.end()}, e->result.status});
                if (e->header.cls != wire::kClsPresence) {
                    continue;
                }
                if (e->header.kind == proto::kKindPresenceHello && welcomes) {
                    send(conns_[i], sim_.welcome());
                    ++welcomed;
                } else if (e->header.kind == proto::kKindPresenceBye) {
                    const auto bye = proto::decode_presence_bye(e->body);
                    byes.push_back(bye ? bye->reason : 0xFF);
                }
            }
            ++i;
        }
        if (welcomes && now - beat_at_ >= 200'000) {
            beat_at_ = now;
            for (const int fd : conns_) {
                send(fd, sim_.heartbeat());
            }
        }
    }

private:
    static void send(int fd, const std::vector<uint8_t> &env)
    {
        std::vector<uint8_t> frame{static_cast<uint8_t>(env.size()), static_cast<uint8_t>(env.size() >> 8)};
        frame.insert(frame.end(), env.begin(), env.end());
#ifdef MSG_NOSIGNAL
        const int flags = MSG_NOSIGNAL;
#else
        const int flags = 0;
#endif
        static_cast<void>(::send(fd, frame.data(), frame.size(), flags));
    }

    HubSim sim_;
    int lfd_ = -1;
    int ufd_ = -1;
    uint16_t port_ = 0;
    std::vector<int> conns_;
    std::map<int, std::vector<uint8_t>> in_;  // what a connection sent of a frame that is not whole yet
    TimeUs beat_at_ = 0;
};

}  // namespace frt
