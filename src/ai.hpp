#pragma once
#include "common.hpp"
#include <functional>
#include <memory>
#include <mutex>
#include <unordered_set>

class Ai {
    class History;
    const Config& cfg;
    std::mutex lock;
    std::unique_ptr<History> history;
    std::unordered_set<Text> answering;
    History& getHistory();
public:
    explicit Ai(const Config& cfg);
    ~Ai();
    bool observe(const Json& event, bool isCommand, int64_t enabledSince);
    void respond(const Json& event, int64_t enabledSince, const std::function<int64_t()>& currentSetting,
                 const std::function<Text(const Text&)>& send, bool forced = false);
};
