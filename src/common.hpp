#pragma once
#include "json.hpp"
#include <chrono>
#include <filesystem>
#include <string>
#include <mutex>
#include <set>
#include <vector>

using Json = nlohmann::json;
using namespace std::chrono_literals;
namespace fs = std::filesystem;
using Text = std::string;

struct InputError : std::runtime_error { using std::runtime_error::runtime_error; };
Text env(const char* name, Text fallback = {});
Text trim(Text value);
Text lower(Text value);
Text token();
Text fileBytes(const fs::path& file, size_t limit);
struct ProcessError : std::runtime_error {
    int code;
    ProcessError(const Text& message, int exitCode) : std::runtime_error(message), code(exitCode) {}
};
void runProcess(const std::vector<Text>& args, std::chrono::seconds timeout, const fs::path& output = {});

struct Temp {
    fs::path dir;
    explicit Temp(const fs::path& root);
    ~Temp();
    Temp(const Temp&) = delete;
    Temp& operator=(const Temp&) = delete;
};

struct Config {
private:
    mutable std::mutex settingsMutex;
    Text commandPrefix = env("YESTE_PREFIX", "!");
    Text ownerList = env("YESTE_OWNERS");
    std::set<Text> disabled;
public:
    Text prefix() const { std::lock_guard guard(settingsMutex); return commandPrefix; }
    Text owners() const { std::lock_guard guard(settingsMutex); return ownerList; }
    bool off(const Text& feature) const { std::lock_guard guard(settingsMutex); return disabled.contains(feature); }
    void configure(const Json& values) {
        auto next = values.at("disabled").get<std::set<Text>>();
        auto sign = values.at("prefix").get<Text>();
        auto extra = values.at("owners").get<Text>();
        if (sign.empty() || sign.size()>5 || sign.find_first_of(" \t\n\r")!=Text::npos) throw InputError("Prefixo inválido");
        std::lock_guard guard(settingsMutex);
        commandPrefix.swap(sign);
        ownerList.swap(extra);
        disabled.swap(next);
    }
    const fs::path state = fs::absolute(env("YESTE_CPP_STATE", "state"));
    const fs::path renderer = fs::absolute(env("YESTE_WEBP_BIN", "build/yeste-webp"));
    const fs::path videoRenderer = fs::absolute(env("YESTE_WEBP_VIDEO_BIN", "build/yeste-webp-video"));
    const fs::path games = fs::absolute(env("YESTE_GAMES_BIN", "build/yeste-games"));
    const fs::path gameData = fs::absolute(env("YESTE_GAMES_DATA", "games/data"));
    const fs::path aiKeyFile = env("ZWONE_GEMINI_KEY_FILE", (state / "gemini.key").string());
    const fs::path aiPixFile = env("ZWONE_PIX_FILE", (state / "pix.txt").string());
};
