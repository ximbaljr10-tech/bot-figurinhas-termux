#pragma once
#include "../src/common.hpp"
#include <random>

namespace game {
struct Request {
    Text command, arg, prefix, chat, sender, alternate, bio, groupName;
    std::vector<Text> targets, members;
    bool admin, enabled;
    fs::path data;
};
struct Reply {
    Text text{};
    std::vector<Text> mentions{};
    Text image{};
};

class State {
    fs::path path;
    int lock = -1;
public:
    State(const fs::path& directory, const Text& chat, const Text& table);
    State(const State&) = delete;
    State& operator=(const State&) = delete;
    ~State();
    Json load() const;
    void save(Json state) const;
    void clear() const;
};

Reply stateless(const Request& req);
Reply board(const Request& req, State& state);
Reply hangman(const Request& req, State& state);
std::mt19937& random();
int roll(int limit);
Text mention(const Text& jid);
int64_t now();
}
