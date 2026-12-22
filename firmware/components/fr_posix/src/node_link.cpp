// fr::core::link_info() and hub_session() for a POSIX node (declared in fr/core/node_net.hpp, where the runtime is said
// to define them; fr_core's core.cpp does on target): what the services that act on a silent hub ask, such as
// BatteryService's test load and HapticService. The answer is the process's Device's (Device::set_net). In a file of
// its own, so a program with an answer of its own (the host suite's tests/fixture_link.cpp) links without this one.
// Design unify-u1-stage3 D8; before it a Linux node linked only because its linker dropped those services.
#include "fr/core/node_net.hpp"
#include "fr/posix/device.hpp"

namespace fr::core {

net::LinkInfo link_info()
{
    posix::Device *d = posix::Device::current();
    return d != nullptr ? d->link_info() : net::LinkInfo{};
}

bool hub_session()
{
    posix::Device *d = posix::Device::current();
    return d != nullptr && d->net().hub_link();
}

}  // namespace fr::core
