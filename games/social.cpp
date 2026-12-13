#include "game.hpp"
#include <algorithm>
#include <array>
#include <map>

namespace game {
namespace {
constexpr std::array cardsMenu{"golpe","gay","feio","corno","gado","gostoso","gostosa"};
constexpr std::array friendsMenu{"casal @","beijo @","tapa @","chute @","matar @"};
constexpr std::array ranking{
    "rankgay", "rankcorno", "rankgado", "rankgostoso", "rankgostosa",
    "rankotakus", "ranknazista", "rankgolpista", "rankpau",
};
struct Card { Text title, caption, image; };
const std::map<Text,Card> cards{
    {"golpe",{"Golpista","Golpista 😈","rnkgolpista"}},
    {"gay",{"gay","gay 🏳️‍🌈\n\nA ficha é só brincadeira 😄","imggay"}},
    {"feio",{"feio","feio(a) 😆","imgfeio"}},
    {"corno",{"corno","corno 🐃","rnkcorno"}},
    {"gado",{"gado","gado 🐂","imggado"}},
    {"gostoso",{"gostoso","gostoso 😄","ficha"}},
    {"gostosa",{"gostosa","gostosa 😄","ficha"}},
};
struct RankCard { Text heading, image; };
const std::map<Text,RankCard> rankCards{
    {"rankgay",{"🤖RANK DOS 5 MAIS GAYS DO GRUPO","imggay"}},
    {"rankcorno",{"RANK DOS 5 MAIS CORNO DO GRUPO 🐂","rnkcorno"}},
    {"rankgado",{"RANK DOS 5 MAIS GADO DO GRUPO 🐂🐃","rnkgado"}},
    {"rankgostoso",{"RANK DOS 5 MAIS GOSTOSOS DO GRUPO 😏🔥","rank"}},
    {"rankgostosa",{"RANK DAS 5 MAIS GOSTOSAS DO GRUPO 😏🔥","rank"}},
    {"rankotakus",{"🏆 RANK DOS OTAKUS DO GRUPO","rnkotaku"}},
    {"ranknazista",{"🏆 RANK DOS VILÕES DO GRUPO","rank"}},
    {"rankgolpista",{"*🦹‍♂️ RANK DOS 5 MAIS GOLPISTA DO GRUPO 😈*","rnkgolpista"}},
    {"rankpau",{"🏆 RANK DO GRUPO · MEDIDAS SORTEADAS","rank"}},
};
struct Scene { Text action, emoji; };
const std::map<Text,Scene> scenes{
    {"beijo",{"Você mandou um beijo pra","😁👉👈❤"}},
    {"tapa",{"Você acabou de dar um tapa de brincadeira em","🔥"}},
    {"chute",{"Você acabou de dar um chute em","🤡"}},
    {"matar",{"Você eliminou na brincadeira","😈👹"}},
};
Text utf8(unsigned cp) {
    Text s;
    if (cp < 128) s += static_cast<char>(cp);
    else if (cp < 0x800) {
        s += static_cast<char>(0xC0 | cp >> 6); s += static_cast<char>(0x80 | (cp & 63));
    } else if (cp < 0x10000) {
        s += static_cast<char>(0xE0 | cp >> 12); s += static_cast<char>(0x80 | ((cp >> 6) & 63));
        s += static_cast<char>(0x80 | (cp & 63));
    } else {
        s += static_cast<char>(0xF0 | cp >> 18); s += static_cast<char>(0x80 | ((cp >> 12) & 63));
        s += static_cast<char>(0x80 | ((cp >> 6) & 63)); s += static_cast<char>(0x80 | (cp & 63));
    }
    return s;
}
Text nick(Text value, unsigned upper, unsigned small, unsigned digits = 0) {
    Text output;
    for (unsigned char ch : value) {
        if (ch >= 'A' && ch <= 'Z') output += utf8(upper + ch - 'A');
        else if (ch >= 'a' && ch <= 'z') output += utf8(small + ch - 'a');
        else if (digits && ch >= '0' && ch <= '9') output += utf8(digits + ch - '0');
        else output += static_cast<char>(ch);
    }
    return output;
}
}

Reply stateless(const Request& req) {
    const auto& c = req.command;
    const auto target = req.targets.empty() ? req.sender : req.targets.front();
    if (c == "menu") {
        const auto& p=req.prefix;
        Text menu="🎉 *BRINCADEIRAS DO P7*\n\n"
            "🎮 *Jogos*\n➜ "+p+"forca — comece e responda com uma letra\n➜ "+
            p+"jogodavelha @ — desafie alguém\n➜ "+p+"ppt — pedra, papel e tesoura\n";
        const auto appendSection = [&](const Text& heading, const auto& entries) {
            menu += "\n" + heading + "\n";
            for (const auto& name : entries) menu += "➜ " + p + name + "\n";
        };
        appendSection("🪪 *Fichas* · use sozinho ou marque alguém",cardsMenu);
        appendSection("👥 *Com amigos*",friendsMenu);
        menu+="\n✨ *Outros*\n➜ "+p+"chance (pergunta)\n➜ "+p+"gerarnick\n➜ "+p+"biografia\n➜ "+
            p+"conselhobiblico\n";
        appendSection("🏆 *Rankings*",ranking);
        return {menu,{},"menu"};
    }
    if (c == "chance") return {req.arg.empty()
        ? "Você precisa digitar da forma correta\nExemplo: " + req.prefix + "chance de eu ganhar hoje"
        : "A chance " + req.arg + "\n\né de... " + std::to_string(roll(100)) + "%"};
    if (c == "biografia") return {req.bio.empty() ? "Privado ou inexistente." : req.bio};
    if (c == "conselhobiblico") {
        auto verses = Json::parse(fileBytes(req.data/"conselhos.json",128*1024));
        return {"Conselhos Bíblico para você:\n\n- " + verses.at(roll(verses.size())).get<Text>()};
    }
    if (c == "gerarnick") {
        if (req.arg.empty() || req.arg.size() > 96) return {"Escreveva um nome para eu enviar ele com letras modificadas, Exemplo: " + req.prefix + "gerarnick p7"};
        return {"Lista com base no Nick informado, para encontrar melhor fonte para utilizar:\n\n" + nick(req.arg,0x1d400,0x1d41a,0x1d7ce) +
            "\n\n" + nick(req.arg,0x1d468,0x1d482) + "\n\n" + nick(req.arg,0x1d5d4,0x1d5ee,0x1d7ec) +
            "\n\n" + nick(req.arg,0x1d670,0x1d68a,0x1d7f6) + "\n\n" + nick(req.arg,0xff21,0xff41,0xff10)};
    }
    if (c == "ppt") {
        const std::array<Text,3> choices{"pedra","papel","tesoura"};
        const auto choice = std::find(choices.begin(),choices.end(),lower(req.arg));
        if (choice == choices.end()) return {"Você deve digitar " + req.prefix + "ppt pedra, " + req.prefix + "ppt papel ou " + req.prefix + "ppt tesoura"};
        const auto hand = choice - choices.begin();
        const auto bot = roll(3);
        auto result = hand == bot ? "O jogo terminou em empate" : (hand - bot + 3) % 3 == 1 ? "Vitória do jogador" : "A vitória é do BOT";
        return {"O BOT jogou: " + choices[bot] + "\nO jogador jogou: " + *choice + "\n\n" + result};
    }
    if (c == "casal") {
        std::vector<Text> pair = req.targets;
        if (pair.size() == 2 && pair[0] == pair[1]) pair.pop_back();
        auto members = req.members;
        std::shuffle(members.begin(),members.end(),random());
        for (const auto& id : members) {
            if (pair.size() == 2) break;
            if (std::find(pair.begin(),pair.end(),id) == pair.end()) pair.push_back(id);
        }
        if (pair.size() != 2) return {"Marque duas pessoas para formar o casal."};
        return {"🌟 Casal do grupo com ॐ " + std::to_string(roll(100)) +
            "% ✨ de chance pra dar certo 😏:\n\n☈ 💑 " + mention(pair[0]) +
            "\nﮩ٨ـﮩﮩ٨ـ♡ﮩ٨ـﮩﮩ٨ـ\n☈ 💑 " + mention(pair[1]) + "\n\nBot: P7",pair,"casal"};
    }
    if (const auto scene = scenes.find(c); scene != scenes.end()) {
        if (req.targets.size() != 1) return {"Marque uma pessoa com @ ou responda a uma mensagem dela."};
        return {scene->second.action + " " + mention(target) + " " + scene->second.emoji,{target}};
    }
    if (const auto rank = rankCards.find(c); rank != rankCards.end()) {
        auto people = req.members;
        std::sort(people.begin(),people.end());
        people.erase(std::unique(people.begin(),people.end()),people.end());
        std::shuffle(people.begin(),people.end(),random());
        if (people.size() > 5) people.resize(5);
        if (people.empty()) return {"Não consegui encontrar membros para o ranking."};
        auto heading = rank->second.heading;
        if (c == "rankgay") {
            if (!req.groupName.empty()) heading += " [ " + req.groupName + " ]";
            heading = "*" + heading + "🏳️‍🌈*";
        }
        Text result = heading;
        for (const auto& person : people) {
            result += "\n\n" + std::to_string(c == "rankpau" ? 5 + roll(26) : roll(100)) +
                (c == "rankpau" ? " cm " : "% ") + mention(person);
        }
        return {result,people,rank->second.image};
    }
    if (const auto found = cards.find(c); found != cards.end()) {
        const auto& card = found->second;
        return {"O quanto você é " + card.title + "?\n\n「 " + mention(target) +
            " 」Você é: ❰ " + std::to_string(roll(100)) + "% ❱ " + card.caption,{target},card.image};
    }
    return {};
}
}
