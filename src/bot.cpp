#include "bot.hpp"
#include "alteradores.hpp"
#include "status.hpp"
#include "sticker_texts.hpp"
#include <algorithm>
#include <cmath>
#include <iostream>
#include <set>
#include <sstream>

namespace {
const std::set<Text> stickers{"s","st","stk","sticker","stiker","figurinha","tofig"};
bool mediaKind(const Text& kind) { return kind == "video" || kind == "image" || kind == "sticker"; }

}

Bot::Bot(const Config& config, Transport& transport)
    : cfg(config), wa(transport), groups(cfg,wa), games(cfg,wa), media(cfg,wa), ai(cfg) {}

int64_t Bot::observeAi(const Json& event, bool isCommand) {
    try {
        const auto enabled = groups.aiSince(event.at("chat"));
        if (!enabled || isCommand || groups.muted(event)) return 0;
        const bool natural = ai.observe(event, isCommand, enabled);
        if (natural) return enabled;
        return groups.consumePursuit(event) ? -enabled : 0;
    } catch (const std::exception&) {
        std::cerr << "IA: não foi possível registrar mensagem.\n";
        return 0;
    }
}

void Bot::respondAi(const Json& event, int64_t enabledSince) {
    const auto chat = event.at("chat").get<Text>();
    const bool forced = enabledSince < 0;
    if (forced) enabledSince = -enabledSince;
    const auto currentSetting = [&] { return groups.aiSince(chat); };
    try {
        if (currentSetting() != enabledSince || groups.moderate(event)) return;
        ai.respond(event, enabledSince, currentSetting, [&](const Text& text) {
            return wa.request({{"op","text"},{"chat",chat},{"id",event.at("id")},{"text",text}}).value("id", Text{});
        }, forced);
    } catch (const std::exception& error) {
        std::cerr << "IA: " << error.what() << '\n';
        try {
            if (currentSetting() == enabledSince)
                reply(event, "*A IA está indisponível agora. Tente novamente em instantes.*");
        } catch (...) {}
    }
}
Text Bot::commandPrefix(const Json& event) {
    return groups.matchingPrefix(event.value("chat",Text{}),trim(event.value("text",Text{})));
}
void Bot::reply(const Json& input, const Text& text) {
    wa.request({{"op","text"},{"chat",input.at("chat")},{"id",input.value("id", Text{})},{"text",text}});
}
bool Bot::shouldAutoSticker(const Json& event) {
    if (event.value("event", Text{}) != "message") return false;
    const auto kind = event.value("kind", Text{});
    if (kind != "image" && kind != "video") return false;
    if (event.value("viewOnce", false) || (kind == "video" && event.value("seconds", 0.0) > stickerText::acceptedVideoSeconds))
        return false;
    const auto caption = trim(event.value("text", Text{}));
    const auto activePrefixes = groups.prefixes(event.value("chat",Text{}));
    for (const auto& prefix : activePrefixes) if (caption.starts_with(prefix)) return false;
    std::istringstream words(lower(caption));
    for (Text word; words >> word;) {
        for (const auto& active : activePrefixes) {
            const auto prefix = lower(active);
            if (word.starts_with(prefix) && stickers.contains(word.substr(prefix.size()))) return false;
        }
    }
    return groups.autoStickerEnabled(event.value("chat", Text{}));
}

void Bot::message(const Json& event) {
    if (groups.moderate(event)) return;
    if (shouldAutoSticker(event)) {
        try { media.stickerFrom(event,event.at("id")); }
        catch (const std::exception& error) { std::cerr << "Autofigurinha: " << error.what() << '\n'; }
        return;
    }
    const auto text = trim(event.value("text", Text{}));
    const auto prefix = groups.matchingPrefix(event.value("chat",Text{}),text);
    if (prefix.empty()) {
        const auto quoted = event.find("quote");
        const bool hangmanReply = quoted != event.end() && quoted->is_object() && quoted->value("forca",false);
        if (text.size() <= 4 || hangmanReply) games.move(event,text,groups.gamesEnabled(event.value("chat",Text{})));
        return;
    }
    const auto rest = trim(text.substr(prefix.size()));
    const auto head = rest.find_first_of(" \t\r\n");
    const auto command = lower(rest.substr(0,head));
    const auto arg = head == Text::npos ? Text{} : trim(rest.substr(head + 1));
    if (command.empty()) return;
    if ((stickers.contains(command) && cfg.off("s")) ||
        ((command=="cortar" || command=="corte" || command=="corta" || command=="recorte" || command=="dcortar") && cfg.off("cortar")) ||
        ((command=="amassar" || command=="toimg" || command=="perfil" || command=="perfim") &&
         cfg.off(command=="perfim"?"perfil":command)) ||
        ((alteradores::matches(command) || command=="alteradores" || command=="menualteradores") && cfg.off("alteradores"))) return;
    if (command == "menu") {
        const auto& p = prefix;
        const Text menu=Text("🤖 *P7BOT*\n\n"
            "📸 *Figurinhas*\n")+
            p+"s — cria figurinha de foto ou vídeo\n"+
            p+"cortar · "+p+"amassar · "+p+"dublar\n"+
            p+"autosticker · "+p+"tofig · "+p+"toimg\n\n"
            "🎵 *Áudio e vídeo*\n"+
            p+"alteradores — efeitos de áudio e vídeo\n\n"
            "🎮 *Brincadeiras*\n"+
            p+"brincadeiras — veja os jogos\n"+
            p+"forca · "+p+"jogodavelha\n\n"
            "🛡️ *Grupo*\n"+
            p+"admins — chama os administradores\n"+
            p+"ban — remove membro marcado ou citado\n"+
            p+"mute · "+p+"desmute · "+p+"castigo 60 — moderação por menção ou resposta\n"+
            p+"denuciar — abre uma enquete de denúncia\n"+
            p+"bemvindo · "+p+"legendabv · "+p+"setbv · "+p+"rmbv\n"+
            p+"grupo · "+p+"abrirgp · "+p+"fechargp\n"+
            p+"abrirauto · "+p+"fecharauto · "+p+"modobrincadeira\n"+
            p+"antilink · "+p+"antimedia · "+p+"antistatus\n"+
            p+"anticall2 · "+p+"antichatvoice\n"+
            p+"advertencia · "+p+"menuadvertencia · "+p+"listaadv\n"+
            p+"promover @pessoa · "+p+"rebaixar @pessoa · "+p+"admins\n\n"+
            "⚙️ *Ajustes*\n"+
            p+"ping · "+p+"multiprefixo · "+p+"prefixos\n"+
            p+"perfil @pessoa · "+
            p+"add_prefixo · "+p+"tirar_prefixo\n"+
            p+"ativar ia · "+p+"desativar ia · "+p+"perseguir @pessoa (3 respostas) · "+p+"perseguir off";
        wa.request({{"op","menu"},{"chat",event.at("chat")},{"id",event.at("id")},{"text",menu}});
        return;
    }
    if (command == "alteradores" || command == "menualteradores") {
        reply(event,alteradores::menu(prefix));
        return;
    }
    if (isStatusCommand(command)) {
        reply(event,statusMessage(event));
        return;
    }
    if (command == "perfil" || command == "perfim") {
        Json targets=Json::array();
        if (const auto mentions=event.find("mentions"); mentions!=event.end() && mentions->is_array())
            for (const auto& jid:*mentions) if (jid.is_string()) { targets.push_back(jid); break; }
        if (targets.empty()) {
            const auto quoted=event.value("quotedSender",Text{});
            const auto quotedAlt=event.value("quotedSenderAlt",Text{});
            if (!quoted.empty()) targets.push_back(quoted);
            if (!quotedAlt.empty()) targets.push_back(quotedAlt);
        }
        if (targets.empty()) {
            targets.push_back(event.value("sender",Text{}));
            const auto alternate=event.value("senderAlt",Text{});
            if (!alternate.empty()) targets.push_back(alternate);
        }
        const auto self=targets.front()==event.value("sender",Text{}) ||
            targets.front()==event.value("senderAlt",Text{});
        wa.request({{"op","profile"},{"chat",event.at("chat")},{"id",event.value("id",Text{})},
            {"actors",targets},{"name",self ? event.value("pushName",Text{}) : Text{}}});
        return;
    }
    if (groups.dispatch(event, command, arg)) return;
    if (Games::matches(command) && games.dispatch(event,command,arg,prefix,groups.gamesEnabled(event.value("chat",Text{})))) return;
    if (alteradores::matches(command)) {
        alteradores::run(cfg,wa,event,command,prefix);
        return;
    }

    static const std::set<Text> cuts{"cortar","corte","corta","recorte","dcortar"};
    static const std::set<Text> adjust{"ajustar","ajuste","ajusta","ajustarfig","consertar","concertar"};
    const auto chat = event.at("chat").get<Text>();
    const auto id = event.at("id").get<Text>();
    if (adjust.contains(command)) {
        reply(event,"Use " + prefix + "cortar para recortar ou " + prefix + "amassar para deixar a figurinha quadrada.");
    } else if (stickers.contains(command) || cuts.contains(command) || command == "amassar" || command == "toimg") {
        const auto isCut = cuts.contains(command);
        const auto square = command == "amassar";
        Json source = event;
        if (auto match = event.find("quote"); match != event.end() && match->is_object()) {
            source = *match;
            source["chat"] = chat;
        }
        auto kind = source.value("kind",Text{});
        if (command == "toimg") {
            if (kind != "sticker") throw InputError("Responda a uma figurinha com " + prefix + "toimg.");
            media.imageFromSticker(source,id);
            return;
        }
        if (!mediaKind(kind) || ((isCut || square) && kind != "sticker")) {
            if (square) throw InputError("↔️ Responda a uma figurinha com " + prefix + "amassar.");
            if (isCut) throw InputError(stickerText::cropHelp(cfg.prefix()));
            throw InputError(stickerText::missingMedia(cfg.prefix()+command));
        }
        if (square) {
            media.squareSticker(source,id);
            return;
        }
        const auto duration = source.value("seconds",0.0);
        if (kind=="video" && std::isfinite(duration) && duration > stickerText::acceptedVideoSeconds)
            throw InputError(stickerText::tooLong(duration));
        wa.notify({{"op","waiting"},{"chat",chat},{"id",id},{"text","Calma bb p7 já tá terminando..."}});
        try {
            media.stickerFrom(source,id);
        } catch (const stickerText::SizeError&) {
            if (isCut) throw InputError(stickerText::cropFailed);
            if (kind=="image") throw InputError(stickerText::imageTooLarge);
            if (kind=="video") throw InputError(stickerText::videoTooLarge);
            throw;
        } catch (const InputError&) {
            if (isCut) throw InputError(stickerText::cropFailed);
            throw;
        } catch (const std::exception& error) {
            std::cerr << "Figurinha: " << error.what() << '\n';
            if (isCut) throw InputError(stickerText::cropFailed);
            if (kind=="image") throw InputError(stickerText::imageFailed);
            if (kind=="video") {
                const Text reason = error.what();
                if (reason == "Escolha uma mídia comum.")
                    throw InputError("⚠️ Envie o vídeo como mídia normal, em vez de visualização única.");
                if (reason == "Mídia não encontrada.")
                    throw InputError("⚠️ Esse vídeo não está mais disponível para o bot. Envie o arquivo e responda a ele com o comando.");
                throw InputError(stickerText::videoFailed);
            }
            throw;
        }
    } else {
        wa.request({{"op","unknown"},{"chat",chat},{"id",id},{"prefix",prefix},{"text","Comando não encontrado, bb. Digita certin ou confere no "+prefix+"menu."}});
    }
}
void Bot::event(const Json& event) {
    try {
        const auto type = event.value("event",Text{});
        if (type == "message") message(event);
        else if (type == "group_join") groups.joined(event);
        else if (type == "call") groups.call(event);
        else if (type == "status_mention") groups.statusMention(event);
        else if (type == "report_false") groups.reportFalse(event);
    } catch (const std::exception& e) {
        std::cerr << "Comando: " << e.what() << '\n';
        if (event.value("event",Text{}) == "group_join" || event.value("event",Text{}) == "call" || event.value("event",Text{}) == "status_mention" ||
            event.value("event",Text{}) == "report_false") return;
        try {
            const auto* known = dynamic_cast<const InputError*>(&e);
            if (known || !commandPrefix(event).empty())
                reply(event,known ? known->what() : "Não consegui concluir. Tente novamente.");
        } catch (...) {}
    }
}
Json Bot::reportEvent(const Json& event) {
    const auto type=event.value("event",Text{});
    if (type=="report_approved") return groups.reportApproved(event);
    if (type=="report_false") return groups.reportFalse(event);
    if (type=="report_annul") return groups.reportAnnul(event);
    if (type=="flood_strike") return groups.floodStrike(event);
    throw InputError("Evento de denúncia desconhecido.");
}
