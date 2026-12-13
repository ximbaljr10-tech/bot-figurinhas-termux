#pragma once
#include "common.hpp"
#include <future>
#include <mutex>
#include <unordered_map>

class Transport {
    std::mutex lock;
    unsigned next{};
    bool closed{};
    std::unordered_map<unsigned, std::promise<Json>> pending;
public:
    Json request(Json packet, std::chrono::seconds timeout = 45s);
    void notify(Json packet);
    void respond(Json packet);
    void receive(const Json& packet);
    void close();
};
