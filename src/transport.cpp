#include "transport.hpp"
#include <iostream>

Json Transport::request(Json packet, std::chrono::seconds timeout) {
    auto task = std::promise<Json>();
    auto result = task.get_future();
    unsigned ticket;
    {
        std::lock_guard guard(lock);
        if (closed) throw std::runtime_error("transporte encerrado");
        ticket = ++next;
        packet["request"] = ticket;
        pending.emplace(ticket, std::move(task));
        std::cout << packet.dump() << std::endl;
    }
    if (result.wait_for(timeout) == std::future_status::timeout) {
        std::lock_guard guard(lock);
        pending.erase(ticket);
        throw std::runtime_error("WhatsApp demorou a responder");
    }
    return result.get();
}
void Transport::notify(Json packet) {
    std::lock_guard guard(lock);
    if (closed) return;
    packet["request"] = ++next;
    std::cout << packet.dump() << std::endl;
}
void Transport::respond(Json packet) {
    std::lock_guard guard(lock);
    if (closed) return;
    std::cout << packet.dump() << std::endl;
}
void Transport::receive(const Json& packet) {
    std::lock_guard guard(lock);
    if (auto slot = pending.find(packet.at("response").get<unsigned>()); slot != pending.end()) {
        if (packet.value("ok", false)) slot->second.set_value(packet.value("data", Json::object()));
        else slot->second.set_exception(std::make_exception_ptr(std::runtime_error(packet.value("error", Text("WhatsApp recusou a ação")))));
        pending.erase(slot);
    }
}
void Transport::close() {
    std::lock_guard guard(lock);
    closed = true;
    pending.clear();
}
