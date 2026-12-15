#pragma once
#include "media.hpp"
#include "groups.hpp"
#include "games.hpp"
#include "ai.hpp"

class Bot {
    const Config& cfg;
    Transport& wa;
    Groups groups;
    Games games;
    Media media;
    Ai ai;
    void message(const Json& event);
    void reply(const Json& event, const Text& text);
public:
    Bot(const Config& cfg, Transport& wa);
    Text commandPrefix(const Json& event);
    bool shouldAutoSticker(const Json& event);
    int64_t observeAi(const Json& event, bool isCommand);
    void respondAi(const Json& event, int64_t enabledSince);
    void event(const Json& event);
    Json reportEvent(const Json& event);
    Json panel(const Json& input) { return groups.panel(input); }
    void tick() { groups.tick(); }
};
