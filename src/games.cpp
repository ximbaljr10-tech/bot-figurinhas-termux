#include "games.hpp"
#include <algorithm>
#include <fstream>
#include <string_view>

namespace {
struct Route { std::string_view command, game; };
constexpr Route routes[] = {
#define GAME(command, game) {command, game},
#include "game_routes.inc"
#undef GAME
};

std::string_view findRoute(std::string_view command) {
    for (const auto& route : routes) if (route.command == command) return route.game;
    return {};
}

bool isGroup(const Text& chat) {
    return chat.ends_with("@g.us") &&
           chat.find_first_not_of("0123456789-") == chat.size()-5;
}

std::vector<Text> targets(const Json& event) {
    auto output = event.value("mentions",std::vector<Text>{});
    std::erase_if(output, [](const auto& entry) { return entry.empty(); });
    const auto quoted = event.value("quotedSender",Text{});
    if (output.empty() && !quoted.empty()) output.push_back(quoted);
    if (output.size() > 2) output.resize(2);
    return output;
}
}

bool Games::matches(const Text& command) { return !findRoute(command).empty(); }

bool Games::dispatch(const Json& event, const Text& command, const Text& arg, const Text& prefix, bool enabled) {
    const auto route = findRoute(command);
    if (route.empty()) return false;
    execute(event,Text(route),arg,prefix,enabled);
    return true;
}

void Games::move(const Json& event, const Text& text, bool enabled) {
    if (!enabled || event.value("kind",Text{}) != "text") return;
    const auto chat = event.value("chat",Text{});
    if (!isGroup(chat)) return;
    const auto quote=event.find("quote");
    if (!text.empty() && text.size()<=80 && quote!=event.end() && quote->is_object() &&
        quote->value("forca",false) && fs::exists(cfg.state/"games"/(chat+".forca.json"))) {
        execute(event,"r-f",text,cfg.prefix(),enabled);
        return;
    }
    const auto move = lower(text);
    if (!(move.size() == 1 && move[0] >= '1' && move[0] <= '9') &&
        move != "s" && move != "sim" && move != "ok" && move != "n" &&
        move != "não" && move != "nao" && move != "no") return;
    if (fs::exists(cfg.state/"games"/(chat+".velha.json")))
        execute(event,"move",move,cfg.prefix(),enabled);
}

void Games::execute(const Json& event, const Text& command, const Text& arg, const Text& prefix, bool enabled) {
    const auto chat = event.value("chat",Text{});
    const auto sender = event.value("sender",Text{});
    if (chat.empty() || sender.empty()) return;
    const auto reply = [&](const Text& text, const Json& mentions = Json::array()) {
        wa.request({{"op","text"},{"chat",chat},{"id",event.at("id")},{"text",text},{"mentions",mentions}});
    };
    const bool utility = command == "biografia" || command == "conselhobiblico" || command == "gerarnick";
    if (!utility && !isGroup(chat)) {
        reply("Use as brincadeiras no grupo.");
        return;
    }
    if (!utility && !enabled) {
        reply("Peça a um admin para ligar com " + prefix + "modobrincadeira.");
        return;
    }
    auto members = std::vector<Text>{};
    Text groupName;
    auto mentions = targets(event);
    bool admin = event.value("fromMe",false);
    if (command.starts_with("rank") || (command == "casal" && mentions.size() < 2)) {
        auto result = wa.request({{"op","game_members"},{"chat",chat}});
        members = result.value("members",std::vector<Text>{});
        groupName = result.value("groupName",Text{});
    } else if ((command == "rv" || command == "rv-forca") && !admin) {
        auto result = wa.request({{"op","role"},{"chat",chat},{"actor",sender}});
        admin = result.value("admin",false);
        if (!admin) {
            for (const auto& id : result.value("ids",std::vector<Text>{})) {
                if (cfg.owners() == id || (","+cfg.owners()+",").find(","+id+",") != Text::npos) admin = true;
            }
        }
    }
    Text bio;
    if (command == "biografia") {
        const auto who = mentions.empty() ? sender : mentions.front();
        auto result = wa.request({{"op","game_status"},{"actor",who}});
        bio = result.value("status",Text{});
    }

    Temp tmp(cfg.state);
    const auto req = tmp.dir/"game.json";
    const auto res = tmp.dir/"answer.json";
    {
        std::ofstream out(req);
        out << Json{{"game",command},{"arg",arg},{"prefix",prefix},{"chat",chat},{"sender",sender},
            {"senderAlt",event.value("senderAlt",Text{})},{"mentions",mentions},
            {"members",members},{"admin",admin},{"bio",bio},{"groupName",groupName},{"enabled",enabled}}.dump();
        if (!out) throw std::runtime_error("entrada do jogo");
    }
    runProcess({cfg.games.string(),req.string(),(cfg.state/"games").string(),cfg.gameData.string()},8s,res);
    const auto result = Json::parse(fileBytes(res,48*1024));
    const auto text = result.value("text",Text{});
    if (text.empty()) return;
    auto marked = result.value("mentions",Json::array());
    const auto image = result.value("image",Text{});
    const bool animation = command == "beijo" || command == "tapa" ||
        command == "chute" || command == "matar";
    if (!image.empty()) {
        wa.request({{"op","game_card"},{"chat",chat},{"id",event.at("id")},{"name",image},
            {"text",text},{"mentions",marked}},45s);
    } else if (animation && marked.size() == 1 && fs::exists(cfg.gameData/(command+".mp4"))) {
        wa.request({{"op","game_clip"},{"chat",chat},{"id",event.at("id")},{"name",command},
            {"text",text},{"mentions",marked}},45s);
    } else reply(text,marked);
}
