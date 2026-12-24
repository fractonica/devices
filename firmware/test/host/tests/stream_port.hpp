// The hub's stream port on loopback: what a node's stream POSTs arrive at (embed_node_test.cpp, services_sensor_test.cpp).
#pragma once

#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace frt {

/** The hub's stream port: every POST's head and its chunks, one thread a connection; a 200 at the end. */
class StreamPort
{
public:
    struct Post {
        std::string head;
        std::vector<std::string> chunks;
        bool ended = false;  // the zero-length chunk came
        bool closed = false;
    };
    StreamPort()
    {
        fd_ = ::socket(AF_INET, SOCK_STREAM, 0);
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        socklen_t len = sizeof(a);
        if (::bind(fd_, reinterpret_cast<sockaddr *>(&a), sizeof(a)) == 0 && ::listen(fd_, 8) == 0 &&
            ::getsockname(fd_, reinterpret_cast<sockaddr *>(&a), &len) == 0) {
            port = ntohs(a.sin_port);
        }
        accept_ = std::thread([this] {
            for (;;) {
                const int c = ::accept(fd_, nullptr, nullptr);
                if (c < 0 || over_) {
                    ::close(c);
                    return;
                }
                size_t i = 0;
                {
                    const std::lock_guard g(m_);
                    i = posts_.size();
                    posts_.emplace_back();
                }
                conns_.emplace_back([this, c, i] { serve(c, i); });
            }
        });
    }
    ~StreamPort()
    {
        over_ = true;
        const int c = ::socket(AF_INET, SOCK_STREAM, 0);  // wakes accept()
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        a.sin_port = htons(port);
        ::connect(c, reinterpret_cast<const sockaddr *>(&a), sizeof(a));
        accept_.join();
        ::close(c);
        for (std::thread &t : conns_) {
            t.join();
        }
        ::close(fd_);
    }
    Post post(size_t i) const
    {
        const std::lock_guard g(m_);
        return i < posts_.size() ? posts_[i] : Post{};
    }
    uint16_t port = 0;
    /** Answer this at once, whatever comes (a hub that did not issue the stream). 0: 200 at the end. */
    std::atomic<int> refuse{0};
    /** Take nothing off the connections meanwhile (a stalled Wi-Fi). */
    std::atomic<bool> stall{false};

private:
    void serve(int c, size_t i)
    {
        std::string buf;
        char tmp[16384];
        const auto need = [&](auto enough) {
            while (!enough()) {
                while (stall && !over_) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(2));
                }
                const ssize_t n = ::recv(c, tmp, sizeof(tmp), 0);
                if (n <= 0) {
                    return false;
                }
                buf.append(tmp, static_cast<size_t>(n));
            }
            return true;
        };
        const auto line = [&](const char *end) {
            std::string out;
            if (need([&] { return buf.find(end) != std::string::npos; })) {
                const size_t at = buf.find(end);
                out = buf.substr(0, at);
                buf.erase(0, at + std::strlen(end));
            }
            return out;
        };
        const std::string head = line("\r\n\r\n");
        {
            const std::lock_guard g(m_);
            posts_[i].head = head;
        }
        if (const int code = refuse; code != 0) {
            const std::string no = "HTTP/1.1 " + std::to_string(code) + " No\r\nContent-Length: 0\r\n\r\n";
            ::send(c, no.data(), no.size(), 0);
            ::shutdown(c, SHUT_WR);
            while (::recv(c, tmp, sizeof(tmp), 0) > 0) {
            }
        }
        while (refuse == 0) {
            const std::string size = line("\r\n");
            const size_t len = size.empty() ? 0 : std::strtoul(size.c_str(), nullptr, 16);
            if (size.empty() || !need([&] { return buf.size() >= len + 2; })) {
                break;
            }
            const std::lock_guard g(m_);
            if (len == 0) {
                posts_[i].ended = true;
                const std::string ok = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
                ::send(c, ok.data(), ok.size(), 0);
                break;
            }
            posts_[i].chunks.push_back(buf.substr(0, len));
            buf.erase(0, len + 2);
        }
        ::close(c);
        const std::lock_guard g(m_);
        posts_[i].closed = true;
    }

    int fd_ = -1;
    std::atomic<bool> over_{false};
    std::thread accept_;
    std::vector<std::thread> conns_;
    mutable std::mutex m_;
    std::vector<Post> posts_;
};

}  // namespace frt
