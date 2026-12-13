#include "mutes.hpp"
#include <algorithm>
#include <charconv>
#include <regex>

namespace mutes {
int64_t now() {
    return std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

bool active(const Json& entries, const std::vector<Text>& ids) {
    if (!entries.is_object()) return false;
    const auto time = now();
    return std::any_of(ids.begin(), ids.end(), [&](const Text& id) {
        const auto row = entries.find(id);
        if (row == entries.end() || !row->is_object()) return false;
        const auto expires = row->value("until", int64_t{});
        return expires == 0 || expires > time;
    });
}

void prune(Json& entries) {
    const auto time = now();
    for (auto it = entries.begin(); it != entries.end();) {
        const auto expires = it->value("until", int64_t{});
        if (expires > 0 && expires <= time) it = entries.erase(it);
        else ++it;
    }
}

std::vector<Text> targets(const Json& event) {
    auto ids = event.value("mentions", std::vector<Text>{});
    if (ids.size() > 1) throw InputError("Marque uma pessoa por vez.");
    if (!ids.empty()) return ids;
    const auto quoted = event.value("quotedSender", Text{});
    const auto alternate = event.value("quotedSenderAlt", Text{});
    if (!quoted.empty()) ids.push_back(quoted);
    if (!alternate.empty() && alternate != quoted) ids.push_back(alternate);
    return ids;
}

Text arguments(const Text& input, const std::vector<Text>& mentions) {
    if (mentions.empty()) return input;
    Text value = input;
    const auto tag = "@" + mentions.front().substr(0, mentions.front().find('@'));
    if (const auto i = value.find(tag); i != Text::npos) value.erase(i, tag.size());
    return trim(value);
}

int64_t minutes(const Text& input) {
    static const std::regex pattern(R"(^(\d{1,6})(?:\s*(?:m|min|minuto|minutos))?$)", std::regex::icase);
    std::smatch match;
    if (!std::regex_match(input, match, pattern)) return 0;
    return std::stoll(match[1].str());
}

Text duration(int64_t minutes) {
    if (minutes < 60) return std::to_string(minutes) + " min";
    Text result = std::to_string(minutes / 60) + " h";
    if (minutes % 60) result += " e " + std::to_string(minutes % 60) + " min";
    return result;
}
}
