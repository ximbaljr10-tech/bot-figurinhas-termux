#pragma once
#include "common.hpp"
#include "transport.hpp"
#include <mutex>

class Groups {
    const Config& cfg;
    Transport& wa;
    std::mutex lock;
    Json rules = Json::object();
    std::mutex changes;
    std::mutex muteChanges;
    void update(const Text& chat, const std::function<void(Json&)>& change);
    Json state(const Text& chat);
    void setting(const Text& chat, bool closed);
    bool owner(const Json& actor) const;
    void reply(const Json& event, const Text& text);
public:
    Groups(const Config& cfg, Transport& wa);
    std::vector<Text> prefixes(const Text& chat);
    Text matchingPrefix(const Text& chat, const Text& text);
    bool dispatch(const Json& event, const Text& command, const Text& argument);
    void joined(const Json& event);
    bool moderate(const Json& event);
    bool muted(const Json& event);
    bool gamesEnabled(const Text& chat);
    int64_t aiSince(const Text& chat);
    bool consumePursuit(const Json& event);
    bool autoStickerEnabled(const Text& chat);
    void call(const Json& event);
    void statusMention(const Json& event);
    Json reportApproved(const Json& event);
    Json reportFalse(const Json& event);
    Json reportAnnul(const Json& event);
    Json floodStrike(const Json& event);
    Json panel(const Json& input);
    void tick();
};
