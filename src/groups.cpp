#include "groups.hpp"
#include "warnings.hpp"
#include "mutes.hpp"
#include <charconv>
#include <cctype>
#include <ctime>
#include <fstream>
#include <iostream>
#include <limits>
#include <map>
#include <regex>
#include <set>
#include <sstream>

namespace {
bool group(const Text& chat) { return chat.ends_with("@g.us"); }

bool toggle(bool active, const Text& argument) {
    if (argument.empty()) return !active;
    if (argument == "1" || argument == "on") return true;
    if (argument == "0" || argument == "off") return false;
    throw InputError("Use 1 para ativar ou 0 para desativar.");
}

bool mediaMessage(const Text& kind) {
    return kind == "image" || kind == "video" || kind == "audio" || kind == "document" ||
           kind == "sticker" || kind == "ptv";
}

Json roleFor(Transport& wa, const Text& chat, const std::vector<Text>& requested) {
    Json result{{"ids",Json::array()},{"known",false},{"admin",false},
                {"botAdmin",false},{"participantId",Text{}}};
    std::vector<Text> ids;
    for (const auto& candidate : requested) {
        if (candidate.empty() || std::find(ids.begin(),ids.end(),candidate) != ids.end()) continue;
        ids.push_back(candidate);
        const auto member = wa.request({{"op","role"},{"chat",chat},{"actor",candidate}});
        result["known"] = result.value("known",false) || member.value("known",false);
        result["admin"] = result.value("admin",false) || member.value("admin",false);
        result["botAdmin"] = result.value("botAdmin",false) || member.value("botAdmin",false);
        if (result.value("participantId",Text{}).empty())
            result["participantId"] = member.value("participantId",Text{});
        for (const auto& id : member.value("ids",std::vector<Text>{}))
            if (!id.empty() && std::find(ids.begin(),ids.end(),id) == ids.end()) ids.push_back(id);
    }
    result["ids"] = ids;
    return result;
}

void mergeRole(Json& into, const Json& other) {
    auto ids = into.value("ids",std::vector<Text>{});
    for (const auto& id : other.value("ids",std::vector<Text>{}))
        if (!id.empty() && std::find(ids.begin(),ids.end(),id) == ids.end()) ids.push_back(id);
    into["ids"] = std::move(ids);
    into["known"] = into.value("known",false) || other.value("known",false);
    into["admin"] = into.value("admin",false) || other.value("admin",false);
    into["botAdmin"] = into.value("botAdmin",false) || other.value("botAdmin",false);
    if (into.value("participantId",Text{}).empty())
        into["participantId"] = other.value("participantId",Text{});
}

bool shareIdentity(const Json& first, const Json& second) {
    const auto left = first.value("ids",std::vector<Text>{});
    const auto right = second.value("ids",std::vector<Text>{});
    return std::any_of(left.begin(),left.end(),[&](const Text& id) {
        return std::find(right.begin(),right.end(),id) != right.end();
    });
}

bool isBotIdentity(const Json& actor, const Json& event) {
    const auto ids = actor.value("ids",std::vector<Text>{});
    const auto botIds = event.value("botIds",std::vector<Text>{});
    return std::any_of(ids.begin(),ids.end(),[&](const Text& id) {
        return std::find(botIds.begin(),botIds.end(),id) != botIds.end();
    });
}

Text mentionId(const Json& actor, const Text& fallback) {
    const auto participant = actor.value("participantId",Text{});
    return participant.empty() ? fallback : participant;
}

Text warningLabel(uint64_t count, uint64_t limit) {
    return "*ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀ " + std::to_string(std::min(count,limit)) + "/" +
        std::to_string(limit) + "*";
}

Text reportStableId(const std::vector<Text>& ids) {
    const auto lid = std::find_if(ids.begin(),ids.end(),[](const Text& id) { return id.ends_with("@lid"); });
    return lid != ids.end() ? *lid : (ids.empty() ? Text{} : ids.front());
}
Text reportMention(const Json& actor, const std::vector<Text>& ids) {
    const auto mention = actor.value("mention",Text{});
    if (!mention.empty()) return mention;
    const auto phone = std::find_if(ids.begin(),ids.end(),[](const Text& id) { return id.ends_with("@s.whatsapp.net"); });
    return phone != ids.end() ? *phone : reportStableId(ids);
}
Text reportName(const Json& actor, const Text& fallback) {
    auto name = actor.value("name",Text{});
    name = trim(name);
    if (name.empty()) return fallback;
    for (char& ch : name) if (ch == '@' || ch == '*' || ch == '_' || ch == '~' || ch == '`') ch = ' ';
    return trim(name);
}

const std::regex linkPattern(R"((https?://|www\.|chat\.whatsapp\.com/|wa\.me/)[^\s]+)",
                      std::regex_constants::icase);
const std::regex timePattern(R"(^(?:[01]?[0-9]|2[0-3]):[0-5][0-9]$)");
}

Groups::Groups(const Config& config, Transport& transport) : cfg(config), wa(transport) {
    const auto path = cfg.state / "groups.json";
    if (fs::exists(path)) rules = Json::parse(fileBytes(path, 8 * 1024 * 1024));
    if (!rules.is_object()) throw std::runtime_error("groups.json deve ser um objeto");
}

bool Groups::owner(const Json& actor) const {
    const auto ids = actor.value("ids", std::vector<Text>{});
    std::istringstream names(cfg.owners());
    for (Text name; std::getline(names, name, ',');) {
        name = trim(name);
        if (!name.empty() && std::find(ids.begin(), ids.end(), name) != ids.end()) return true;
    }
    return false;
}
void Groups::update(const Text& chat, const std::function<void(Json&)>& change) {
    std::lock_guard guard(lock);
    auto next = rules;
    if (!next.contains(chat)) next[chat] = Json::object();
    change(next[chat]);
    auto temp = cfg.state / "groups.json.pending";
    {
        std::ofstream out(temp, std::ios::trunc);
        out << next.dump(2) << '\n';
        out.close();
        if (!out) throw std::runtime_error("não foi possível salvar as regras");
    }
    fs::rename(temp, cfg.state / "groups.json");
    rules = std::move(next);
}
Json Groups::state(const Text& chat) {
    std::lock_guard guard(lock);
    return rules.value(chat, Json::object());
}
// The local panel uses the same lock and atomic writer as chat commands.
// Only publish editable fields, never participant lists or moderation records.
Json Groups::panel(const Json& input) {
    auto chat = input.at("chat").get<Text>();
    if (!group(chat) || chat.size() > 64 || chat.size()<=5 ||
        chat.find_first_not_of("0123456789-") != chat.size()-5) throw InputError("Grupo inválido");
    static const std::set<Text> flags{"autosticker","bemvindo","antilink","brincadeiras","anticall2","antichatvoice","antistatus"};
    // Only the internal filter sends this event. Keep groups.json single-writer.
    if (input.contains("antibot")) {
        const auto& filter=input.at("antibot");
        if (!filter.is_object() || !filter.at("active").is_boolean() || !filter.at("frases").is_array())
            throw InputError("Filtro inválido");
        update(chat,[&](Json& policy){policy["antibot"]=filter;});
        return Json::object();
    }
    if (input.contains("patch")) {
        const auto& patch = input.at("patch");
        if (!patch.is_object()) throw InputError("Configuração inválida");
        update(chat, [&](Json& policy) {
            for (auto& [key, value] : patch.items()) {
                if (flags.contains(key) && value.is_boolean()) policy[key]=value;
                else if (key=="legendabv" && value.is_string() && value.get_ref<const Text&>().size()<=1800) {
                    if (value=="") policy.erase(key);
                    else policy[key]=value;
                } else throw InputError("Opção inválida");
            }
        });
    }
    const auto policy = state(chat);
    Json result = {{"legendabv",policy.value("legendabv",Text{})},
                   {"multiprefix",policy.value("multiprefix",false)}};
    for (const auto& key : flags) result[key]=policy.value(key,false);
    return result;
}

Json Groups::floodStrike(const Json& event) {
    const auto chat = event.value("chat",Text{});
    const auto messageId = event.value("messageId",Text{});
    const auto ids = event.value("targetAliases",std::vector<Text>{});
    if (!group(chat) || messageId.empty() || ids.empty())
        throw InputError("Dados do antiflood incompletos.");
    const auto actor = roleFor(wa,chat,ids);
    if (!actor.value("known",false) || actor.value("admin",false) || owner(actor))
        return {{"ignored",true}};
    const auto aliases = actor.value("ids",std::vector<Text>{});
    warnings::StrikeResult strike;
    update(chat,[&](Json& policy) { strike = warnings::add(policy,aliases,"antiflood:" + messageId); });
    if (!strike.ok || strike.duplicate) return {{"duplicate",true}};
    const auto maximum = warnings::limit(state(chat));
    const auto target = mentionId(actor,ids[0]);
    const bool remove = strike.count >= maximum && actor.value("botAdmin",false);
    const auto notice = remove
        ? "🚫 @" + target.substr(0,target.find('@')) + " repetiu mensagens ou figurinhas e atingiu " +
          std::to_string(strike.count) + "/" + std::to_string(maximum) + " advertências. Removendo do grupo."
        : "⚠️ @" + target.substr(0,target.find('@')) + " repetiu 6 mensagens ou figurinhas. Advertência " +
          std::to_string(strike.count) + "/" + std::to_string(maximum) + ".";
    wa.request({{"op","text"},{"chat",chat},{"text",notice},
        {"mentions",Json::array({target})}});
    if (remove) {
        wa.request({{"op","remove"},{"chat",chat},{"actors",strike.ids}});
        update(chat,[&](Json& policy) { warnings::remove(policy,strike.ids); });
    }
    return {{"warningCount",strike.count},{"warningLimit",maximum},{"removed",remove}};
}
Json Groups::reportApproved(const Json& event) {
    const auto chat = event.value("chat",Text{});
    const auto pollId = event.value("pollId",Text{});
    const auto ids = event.value("targetAliases",std::vector<Text>{});
    if (!group(chat) || pollId.empty() || ids.empty()) throw InputError("Dados da denúncia aprovada incompletos.");
    const auto stableId = reportStableId(ids);
    warnings::StrikeResult strike;
    uint64_t added = 0;
    update(chat,[&](Json& policy) {
        for (unsigned i=1;i<=2;++i) {
            strike = warnings::add(policy,ids,pollId + ":denuncia-aprovada:" + stableId + ":" + std::to_string(i));
            if (strike.ok && !strike.duplicate) ++added;
        }
    });
    if (!strike.ok) throw InputError("Não consegui registrar a advertência da denúncia.");
    const auto maxWarnings = warnings::limit(state(chat));
    const auto fallback = stableId.substr(0,stableId.find('@'));
    const auto mention = reportMention(event.value("target",Json::object()),ids);
    const auto memberName = reportName(event.value("target",Json::object()),fallback);
    const auto deleted = event.value("deletedCount",size_t{});
    const bool pendingRemoval = strike.count >= maxWarnings;
    Text message = "*⚠️ DENÚNCIA CONFIRMADA.*\n➜ *" + memberName + "*: recebeu *+" + std::to_string(added) +
        " advertências* nesta denúncia; total *" +
        std::to_string(strike.count) + "/" + std::to_string(maxWarnings) + "*.\n➜ Mensagens apagadas: *" +
        std::to_string(deleted) + "*.\n" +
        (pendingRemoval ? "*Limite atingido:* a pessoa fica mutada e será removida em *15 minutos*.\n"
                        : "A pessoa permanece no grupo.\n") +
        "Um admin pode reverter respondendo a esta mensagem com *" + cfg.prefix() +
        "reverterdn*" + (pendingRemoval ? " antes da remoção." : ".");
    const auto result = wa.request({{"op","text"},{"chat",chat},{"id",pollId},{"text",message},
        {"mentions",Json::array({mention})}});
    return {{"messageId",result.value("id",Text{})},{"warningCount",strike.count},
        {"warningLimit",maxWarnings},{"warningsAdded",added}};
}

Json Groups::reportFalse(const Json& event) {
    const auto chat = event.value("chat",Text{});
    const auto pollId = event.value("pollId",Text{});
    if (!group(chat) || pollId.empty()) throw InputError("Dados da denúncia falsa incompletos.");
    const auto reporter = event.value("reporter",Json::object());
    const auto voters = event.value("actors",Json::array());
    const auto botIds = event.value("botIds",std::vector<Text>{});
    const bool botAdmin = event.value("botAdmin",false);
    struct Recipient { Json actor; uint64_t strikes{}; };
    std::map<Text,Recipient> recipients;
    const auto addRecipient = [&](const Json& actor,uint64_t quantity) {
        if (!actor.is_object()) return;
        const auto ids = actor.value("ids",std::vector<Text>{});
        const auto stable = reportStableId(ids);
        if (stable.empty() || std::any_of(ids.begin(),ids.end(),[&](const Text& id) {
            return std::find(botIds.begin(),botIds.end(),id) != botIds.end();
        })) return;
        auto& recipient = recipients[stable];
        if (recipient.actor.is_null()) recipient.actor = actor;
        recipient.strikes = std::max(recipient.strikes,quantity);
    };
    addRecipient(reporter,2);
    for (const auto& voter : voters) addRecipient(voter,2);

    struct Outcome { Text stable, mention, name; uint64_t count{}, limit{}, added{}; bool removed{}; };
    std::vector<Outcome> outcomes;
    for (const auto& [stable,recipient] : recipients) {
        const auto ids = recipient.actor.value("ids",std::vector<Text>{});
        warnings::StrikeResult strike;
        uint64_t added = 0;
        update(chat,[&](Json& policy) {
            for (uint64_t i=0;i<recipient.strikes;++i) {
                strike = warnings::add(policy,ids,pollId + ":denuncia-falsa:" + stable + ":" + std::to_string(i+1));
                if (strike.ok && !strike.duplicate) ++added;
            }
        });
        if (!strike.ok) continue;
        const auto maxWarnings = warnings::limit(state(chat));
        bool removed = false;
        const bool isAdmin = recipient.actor.value("admin",false);
        const bool isOwner = owner(Json{{"ids",strike.ids}});
        if (strike.count >= maxWarnings && !isAdmin && !isOwner && botAdmin) {
            try {
                wa.request({{"op","remove"},{"chat",chat},{"actors",strike.ids}});
                update(chat,[&](Json& policy) { warnings::remove(policy,strike.ids); });
                removed = true;
            } catch (const std::exception& error) {
                std::cerr << "Denúncia falsa: falha ao remover participante: " << error.what() << '\n';
            }
        }
        const auto fallback = stable.substr(0,stable.find('@'));
        outcomes.push_back({stable,reportMention(recipient.actor,strike.ids),
            reportName(recipient.actor,fallback),strike.count,maxWarnings,added,removed});
    }
    if (outcomes.empty()) {
        const auto result = wa.request({{"op","text"},{"chat",chat},{"id",pollId},
            {"text","*🚨 DENÚNCIA FALSA — 4 VOTOS.* Não consegui identificar participantes para registrar as advertências."}});
        return {{"messageId",result.value("id",Text{})},{"recorded",0}};
    }
    Text firstMessageId;
    for (size_t offset=0;offset<outcomes.size();offset+=20) {
        const auto end = std::min(outcomes.size(),offset+20);
        Text message = offset == 0 ? "*🚨 DENÚNCIA FALSA — 4 VOTOS.* Advertências registradas:\n"
                                   : "*🚨 DENÚNCIA FALSA — continuação:*\n";
        Json mentions = Json::array();
        for (size_t i=offset;i<end;++i) {
            const auto& item = outcomes[i];
            const auto id = item.mention.substr(0,item.mention.find('@'));
            const auto quantityLabel = item.added == 1 ? " advertência" : " advertências";
            message += "➜ @" + id + " — *" + item.name + "*: recebeu *+" + std::to_string(item.added) +
                quantityLabel + "*; agora está em *" + std::to_string(item.count) + "/" +
                std::to_string(item.limit) + "*" + (item.removed ? " · removido ao atingir o limite" : "") + ".\n";
            mentions.push_back(item.mention);
        }
        const auto result = wa.request({{"op","text"},{"chat",chat},{"id",offset==0 ? pollId : Text{}},
            {"text",message},{"mentions",mentions}});
        if (firstMessageId.empty()) firstMessageId = result.value("id",Text{});
    }
    return {{"messageId",firstMessageId},{"recorded",outcomes.size()}};
}

Json Groups::reportAnnul(const Json& event) {
    const auto chat = event.value("chat",Text{});
    const auto pollId = event.value("pollId",Text{});
    const auto targetIds = event.value("targetAliases",std::vector<Text>{});
    if (!group(chat) || pollId.empty() || targetIds.empty()) throw InputError("Dados para anular a denúncia incompletos.");
    struct Outcome { Json actor; Text stable; uint64_t count{},limit{},added{}; bool removed{}; };
    bool already = false;
    bool targetRemoved = false;
    uint64_t remaining = 0;
    uint64_t removedFromTarget = 0;
    const auto targetWarningsToRemove = event.value("targetWarningsToRemove",uint64_t{1});
    std::vector<Outcome> outcomes;
    const auto voters = event.value("actors",Json::array());
    const auto botIds = event.value("botIds",std::vector<Text>{});
    const bool botAdmin = event.value("botAdmin",false);
    update(chat,[&](Json& policy) {
        if (!policy.contains("reportAnnulSeen") || !policy["reportAnnulSeen"].is_array())
            policy["reportAnnulSeen"] = Json::array();
        for (const auto& value : policy["reportAnnulSeen"])
            if (value.is_string() && value.get<Text>() == pollId) { already = true; return; }
        const auto reduction = warnings::remove(policy,targetIds,targetWarningsToRemove);
        if (!reduction.ok || reduction.removed == 0) return;
        targetRemoved = true;
        remaining = reduction.remaining;
        removedFromTarget = reduction.removed;
        std::set<Text> seen;
        for (const auto& voter : voters) {
            if (!voter.is_object()) continue;
            const auto ids = voter.value("ids",std::vector<Text>{});
            const auto stable = reportStableId(ids);
            if (stable.empty() || !seen.insert(stable).second || std::any_of(ids.begin(),ids.end(),[&](const Text& id) {
                return std::find(botIds.begin(),botIds.end(),id) != botIds.end();
            })) continue;
            warnings::StrikeResult strike;
            uint64_t added = 0;
            for (unsigned i=1;i<=2;++i) {
                strike = warnings::add(policy,ids,pollId + ":anulada:votante:" + stable + ":" + std::to_string(i));
                if (strike.ok && !strike.duplicate) ++added;
            }
            if (strike.ok) outcomes.push_back({voter,stable,strike.count,warnings::limit(policy),added,false});
        }
        policy["reportAnnulSeen"].push_back(pollId);
        while (policy["reportAnnulSeen"].size() > 512) policy["reportAnnulSeen"].erase(policy["reportAnnulSeen"].begin());
    });
    if (already) {
        const auto result = wa.request({{"op","text"},{"chat",chat},{"id",event.value("commandId",Text{})},
            {"text","*Esta denúncia já foi anulada pela administração.*"}});
        return {{"applied",false},{"messageId",result.value("id",Text{})}};
    }
    if (!targetRemoved) {
        const auto result = wa.request({{"op","text"},{"chat",chat},{"id",event.value("commandId",Text{})},
            {"text","*Não encontrei a advertência original.* Nenhuma advertência foi alterada."}});
        return {{"applied",false},{"messageId",result.value("id",Text{})}};
    }
    for (auto& item : outcomes) {
        const bool isAdmin = item.actor.value("admin",false);
        const bool isOwner = owner(Json{{"ids",item.actor.value("ids",std::vector<Text>{})}});
        if (item.count < item.limit || isAdmin || isOwner || !botAdmin) continue;
        try {
            wa.request({{"op","remove"},{"chat",chat},{"actors",item.actor.value("ids",std::vector<Text>{})}});
            update(chat,[&](Json& policy) { warnings::remove(policy,item.actor.value("ids",std::vector<Text>{})); });
            item.removed = true;
        } catch (const std::exception& error) {
            std::cerr << "Anulação de denúncia: falha ao remover votante: " << error.what() << '\n';
        }
    }
    const auto targetMention = reportMention(event.value("target",Json::object()),targetIds);
    const auto targetName = reportName(event.value("target",Json::object()),
        reportStableId(targetIds).substr(0,reportStableId(targetIds).find('@')));
    Text firstMessageId;
    const size_t pageCount = std::max<size_t>(1,(outcomes.size()+19)/20);
    for (size_t page=0;page<pageCount;++page) {
        const size_t start=page*20, end=std::min(outcomes.size(),start+20);
        Text message = page == 0
            ? "*🚨 DENÚNCIA ANULADA PELA ADMINISTRAÇÃO.*\n➜ *" + targetName + "*: " +
                std::to_string(removedFromTarget) + " advertência(s) retirada(s); total *" +
                std::to_string(remaining) + ".*\nDenunciante e quem votou *verdadeira* receberam *2 advertências cada*:\n"
            : "*🚨 DENÚNCIA ANULADA — continuação:*\n";
        Json mentions = Json::array({targetMention});
        for (size_t i=start;i<end;++i) {
            const auto& item=outcomes[i];
            const auto ids=item.actor.value("ids",std::vector<Text>{});
            const auto mention=reportMention(item.actor,ids);
            const auto number=mention.substr(0,mention.find('@'));
            message += "➜ @" + number + " — *" + reportName(item.actor,item.stable.substr(0,item.stable.find('@'))) +
                "*: recebeu *+" + std::to_string(item.added) + "*; agora está em *" +
                std::to_string(item.count) + "/" + std::to_string(item.limit) + "*" +
                (item.removed ? " · removido" : "") + ".\n";
            mentions.push_back(mention);
        }
        if (page == 0) message += "As mensagens apagadas não podem ser restauradas.";
        const auto result=wa.request({{"op","text"},{"chat",chat},{"id",event.value("commandId",Text{})},
            {"text",message},{"mentions",mentions}});
        if (firstMessageId.empty()) firstMessageId=result.value("id",Text{});
    }
    return {{"applied",true},{"messageId",firstMessageId},{"votersWarned",outcomes.size()}};
}
std::vector<Text> Groups::prefixes(const Text& chat) {
    if (!group(chat)) return {cfg.prefix()};
    const auto policy = state(chat);
    if (!policy.value("multiprefix",false)) return {cfg.prefix()};
    std::vector<Text> result;
    const auto found = policy.find("prefixos");
    if (found != policy.end() && found->is_array()) {
        for (const auto& value : *found) {
            if (!value.is_string()) continue;
            const auto prefix = value.get<Text>();
            if (prefix.empty() || prefix.size() > 5 || prefix.find_first_of(" \t\r\n") != Text::npos) continue;
            if (std::find(result.begin(),result.end(),prefix) == result.end()) result.push_back(prefix);
        }
    }
    if (result.empty()) result.push_back(cfg.prefix());
    return result;
}
Text Groups::matchingPrefix(const Text& chat, const Text& text) {
    Text matched;
    for (const auto& prefix : prefixes(chat))
        if (text.starts_with(prefix) && prefix.size() > matched.size()) matched = prefix;
    return matched;
}
void Groups::reply(const Json& event, const Text& text) {
    wa.request({{"op","text"},{"chat",event.at("chat")},{"id",event.value("id", Text{})},{"text",text}});
}
void Groups::setting(const Text& chat, bool closed) {
    wa.request({{"op","setting"},{"chat",chat},{"closed",closed}});
}

bool Groups::dispatch(const Json& event, const Text& cmd, const Text& arg) {
    if (cmd=="admins" || cmd=="admin") {
        const auto chat=event.at("chat").get<Text>();
        if (!group(chat)) throw InputError("Use esse comando no grupo.");
        const auto result=wa.request({{"op","list_admins"},{"chat",chat}});
        const auto admins=result.value("admins",std::vector<Text>{});
        if (admins.empty()) {
            reply(event,"Não encontrei administradores para marcar.");
            return true;
        }
        Text message="📣 *Administradores do grupo*";
        for (const auto& admin:admins) message+="\n➜ @"+admin.substr(0,admin.find('@'));
        wa.request({{"op","text"},{"chat",chat},{"id",event.at("id")},{"text",message},{"mentions",admins}});
        return true;
    }
    static const std::map<Text, Text> toggles = {
        {"antilink","antilink"},{"anticall2","anticall2"},{"antichatvoice","antichatvoice"},
        {"antichatdevoz","antichatvoice"},{"antivoicechat","antichatvoice"},{"antimedia","antimedia"},
        {"antimidias","antimedia"},{"autosticker","autosticker"},{"autofigu","autosticker"},
        {"figuauto","autosticker"},{"figurinhaautomatica","autosticker"},
        {"modobrincadeira","brincadeiras"},{"modobrincadeiras","brincadeiras"},
        {"antistatus","antistatus"},{"antistatusgp","antistatus"},
    };
    const bool schedule = cmd == "abrirgp" || cmd == "fechargp";
    const bool autoMode = cmd == "abrirauto" || cmd == "fecharauto";
    const bool aiOn = cmd == "ativaria" || (cmd == "ativar" && lower(arg) == "ia");
    const bool aiOff = cmd == "desativaria" || (cmd == "desativar" && lower(arg) == "ia");
    const bool pursuitCommand = cmd == "perseguir";
    const bool prefixCommand = cmd == "multiprefixo" || cmd == "multiprefix" || cmd == "prefixos" ||
        cmd == "add_prefixo" || cmd == "tirar_prefixo" || cmd == "rm_prefixo";
    const bool warningMode = cmd == "advertencia" || cmd == "advertencias";
    const bool warningLimit = cmd == "setadv";
    const bool warningAdd = cmd == "addadv" || cmd == "daradv" || cmd == "addadvertencia" || cmd == "adicionaradv";
    const bool warningDel = cmd == "deladv" || cmd == "removeradv" || cmd == "tiraradv";
    const bool warningWords = cmd == "addpalavrasadv" || cmd == "delpalavrasadv" ||
        cmd == "addfraseadv" || cmd == "delfraseadv";
    const bool warningList = cmd == "listaadv" || cmd == "listapalavrasadv";
    const bool warningMenu = cmd == "menuadvertencia" || cmd == "menuadv";
    const bool warningCommand = warningMode || warningLimit || warningAdd || warningDel ||
        warningWords || warningList || warningMenu;
    const bool banCommand = cmd == "ban" || cmd == "banir" || cmd == "kick" || cmd == "remover";
    const bool timedMute = cmd == "castigo";
    const bool muteCommand = cmd == "mute" || cmd == "mude" || cmd == "mutar" || timedMute;
    const bool unmuteCommand = cmd == "desmute" || cmd == "desmutar" || cmd == "unmute";
    const bool adminChange = cmd == "promover" || cmd == "rebaixar";
    const bool welcomeToggle = cmd == "bemvindo" || cmd == "bemvindo1" || cmd == "welcome";
    const bool welcomeCaption = cmd == "legendabv" || cmd == "legendasaiu" ||
        cmd == "setardesc" || cmd == "setardescbv";
    const bool welcomeMedia = cmd == "setbv" || cmd == "letbv" || cmd == "setwelcome" ||
        cmd == "welcomemedia" || cmd == "rmbv" || cmd == "removerbv" || cmd == "deletebv";
    const auto rule = toggles.find(cmd);
    if (!schedule && !autoMode && !prefixCommand && !aiOn && !aiOff && !pursuitCommand && cmd != "grupo" &&
        rule == toggles.end() && !warningCommand && !banCommand && !adminChange && !welcomeToggle &&
        !welcomeCaption && !welcomeMedia && !muteCommand && !unmuteCommand) return false;
    const auto chat = event.at("chat").get<Text>();
    if (!group(chat)) throw InputError("Use esse comando no grupo.");
    if (cmd == "prefixos") {
        Text list = "*Prefixos deste grupo:*";
        for (const auto& prefix : prefixes(chat)) list += "\n➜ " + prefix;
        reply(event,list);
        return true;
    }
    if (warningMenu) {
        const auto p = cfg.prefix();
        reply(event,"*┏━━━━━━━━━━━━━━━━━┓*\n*┃☠️ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ ☠️*\n*┗━━━━━━━━━━━━━━━━━┛*\n\n"
            "*"+p+"advertencia* — liga/desliga o modo de advertências.\n"
            "*"+p+"setadv 5* — muda o limite antes da remoção.\n"
            "*"+p+"addadv @pessoa* — adiciona uma advertência; também vale respondendo à mensagem.\n"
            "*"+p+"deladv @pessoa* — remove uma; use um número ou *todas* para remover mais.\n"
            "*"+p+"addpalavrasadv bola cachorro* — adiciona palavras.\n"
            "*"+p+"delpalavrasadv bola* — remove palavras.\n"
            "*"+p+"addfraseadv voce e um amarelo* — adiciona uma frase.\n"
            "*"+p+"delfraseadv voce e um amarelo* — remove uma frase.\n"
            "*"+p+"listaadv* — mostra a lista deste grupo.\n\n"
            "*ᴍᴇɴꜱᴀɢᴇɴꜱ ᴄᴏᴍ ᴛᴇʀᴍᴏꜱ ᴅᴀ ʟɪꜱᴛᴀ ꜱᴇʀᴀ̃ᴏ ᴀᴘᴀɢᴀᴅᴀꜱ. ᴀᴏ ᴀᴛɪɴɢɪʀ ᴏ ʟɪᴍɪᴛᴇ, ᴏ ᴍᴇᴍʙʀᴏ ᴘᴏᴅᴇ ꜱᴇʀ ʀᴇᴍᴏᴠɪᴅᴏ.*");
        return true;
    }
    if (warningList) {
        const auto policy = state(chat);
        const auto entries = policy.value("warningWords",Json::array());
        Text message = "*┏━━━━━━━━━━━━━━━━━┓*\n*┃☠️ ᴘᴀʟᴀᴠʀᴀꜱ ᴅᴇ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀ ☠️*\n*┗━━━━━━━━━━━━━━━━━┛*\n\n";
        message += "*ᴍᴏᴅᴏ: " + Text(policy.value("advertencia",false) ? "ᴀᴛɪᴠᴏ" : "ᴅᴇꜱᴀᴛɪᴠᴀᴅᴏ") + "*\n";
        message += "*ʟɪᴍɪᴛᴇ: " + std::to_string(warnings::limit(policy)) + " ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ*\n\n";
        size_t total = 0;
        if (entries.is_array()) for (const auto& item : entries) {
            if (!item.is_string()) continue;
            message += "➜ " + item.get<Text>() + "\n";
            ++total;
        }
        if (!total) message += "*ʟɪꜱᴛᴀ ᴠᴀᴢɪᴀ 📭*\n";
        message += "\n*ᴛᴇʀᴍᴏꜱ ᴄᴀᴅᴀꜱᴛʀᴀᴅᴏꜱ: " + std::to_string(total) + "*";
        reply(event,message);
        return true;
    }
    const auto sender = event.value("sender",Text{});
    auto member = roleFor(wa,chat,{sender,event.value("senderAlt",Text{})});
    if (!member.value("admin", false) && !owner(member) && !event.value("fromMe",false)) {
        if (pursuitCommand) {
            try { wa.request({{"op","reaction"},{"chat",chat},{"id",event.value("id",Text{})},{"emoji","❌"}}); }
            catch (...) {}
            return true;
        }
        throw InputError("Apenas administradores podem usar.");
    }
    if (muteCommand || unmuteCommand) {
        const auto prefix = matchingPrefix(chat, trim(event.value("text", Text{})));
        const auto requested = mutes::targets(event);
        if (requested.empty()) throw InputError("Marque uma pessoa ou responda à mensagem dela.");
        const auto target = roleFor(wa, chat, requested);
        const auto ids = target.value("ids", std::vector<Text>{});
        if (muteCommand) {
            if (!target.value("known", false)) throw InputError("Essa pessoa não está no grupo.");
            if (!member.value("botAdmin", false)) throw InputError("O bot precisa ser administrador para apagar mensagens.");
            if (target.value("admin", false) || owner(target) || isBotIdentity(target, event))
                throw InputError("Esse comando só pode ser aplicado a membros comuns.");
        }
        const auto cleaned = mutes::arguments(arg, event.value("mentions", std::vector<Text>{}));
        const auto minutes = timedMute ? mutes::minutes(cleaned) : 0;
        if (timedMute && minutes < 1)
            throw InputError("Use *" + prefix + "castigo 60 @pessoa* ou responda à mensagem com *" + prefix + "castigo 60*. O valor é em minutos.");

        {
            std::lock_guard guard(muteChanges);
            Json changed;
            update(chat, [&](Json& policy) {
                auto& entries = policy["mutes"];
                if (!entries.is_object()) entries = Json::object();
                mutes::prune(entries);
                const bool exists = mutes::active(entries, ids);
                if (unmuteCommand && !exists) throw InputError("Essa pessoa não está mutada.");
                if (muteCommand && exists) throw InputError("Essa pessoa já está mutada. Use *" + prefix + "desmute* primeiro.");
                if (unmuteCommand) {
                    for (const auto& id : ids) {
                        if (!entries.contains(id)) continue;
                        const auto aliases = entries.at(id).value("ids", std::vector<Text>{id});
                        for (const auto& alias : aliases) entries.erase(alias);
                        entries.erase(id);
                    }
                } else {
                    const auto expires = timedMute ? mutes::now() + minutes * 60 : 0;
                    const Json row{{"until", expires}, {"ids", ids}};
                    for (const auto& id : ids) entries[id] = row;
                }
                changed = entries;
            });
            wa.request({{"op","mute_state"},{"chat",chat},{"mutes",changed}});
        }
        const auto id = mentionId(target, requested.front());
        const auto name = "@" + id.substr(0, id.find('@'));
        const Text notice = unmuteCommand ? "✅ " + name + " já pode falar no grupo." :
            timedMute ? "🔇 " + name + " ficou de castigo por *" + mutes::duration(minutes) + "*." :
            "🔇 " + name + " foi mutado. Use *" + prefix + "desmute* para liberar." +
                (cleaned.empty() ? "" : "\nMotivo: " + cleaned);
        wa.request({{"op","text"},{"chat",chat},{"id",event.at("id")},{"text",notice},{"mentions",Json::array({id})}});
        return true;
    }
    if (pursuitCommand) {
        const auto setting=state(chat);
        const auto react=[&](const Text& emoji) {
            try { wa.request({{"op","reaction"},{"chat",chat},{"id",event.value("id",Text{})},{"emoji",emoji}}); }
            catch (...) {}
        };
        if (!setting.value("aiSince",int64_t{})) { react("❌"); return true; }
        const auto parameter=lower(trim(arg));
        const bool disable=parameter=="off" || parameter=="parar" || parameter=="desativar";
        bool sameTarget=false;
        if (disable) {
            update(chat,[&](Json& policy) { policy.erase("aiPursuit"); });
        } else {
            auto requested=event.value("mentions",std::vector<Text>{});
            if (requested.empty()) {
                for (const auto& id : {event.value("quotedSender",Text{}),event.value("quotedSenderAlt",Text{})})
                    if (!id.empty()) requested.push_back(id);
            }
            if (requested.empty()) { react("❌"); return true; }
            const auto target=roleFor(wa,chat,{requested.front()});
            if (!target.value("known",false) || isBotIdentity(target,event)) { react("❌"); return true; }
            const auto targetIds=target.value("ids",std::vector<Text>{});
            const auto previous=setting.value("aiPursuit",Json::object());
            const auto previousIds=previous.is_object() ? previous.value("aliases",std::vector<Text>{}) : std::vector<Text>{};
            sameTarget=std::any_of(targetIds.begin(),targetIds.end(),[&](const Text& id) {
                return std::find(previousIds.begin(),previousIds.end(),id)!=previousIds.end();
            });
            update(chat,[&](Json& policy) {
                if (sameTarget) policy.erase("aiPursuit");
                else policy["aiPursuit"]={{"aliases",targetIds},{"remaining",3}};
            });
        }
        react(disable || sameTarget ? "❌" : "✅");
        return true;
    }
    if (banCommand) {
        if (!member.value("botAdmin",false)) throw InputError("O bot precisa ser administrador para remover membros.");
        std::vector<Text> candidates = event.value("mentions",std::vector<Text>{});
        for (const auto& id : {event.value("quotedSender",Text{}),event.value("quotedSenderAlt",Text{})})
            if (!id.empty() && std::find(candidates.begin(),candidates.end(),id) == candidates.end()) candidates.push_back(id);
        if (candidates.empty()) throw InputError("Marque alguém ou responda à mensagem com " + cfg.prefix() + "ban.");
        std::vector<Json> targets;
        for (const auto& id : candidates) {
            auto target = roleFor(wa,chat,{id});
            if (!target.value("known",false)) continue;
            if (std::any_of(targets.begin(),targets.end(),[&](const Json& existing) { return shareIdentity(existing,target); })) continue;
            if (target.value("admin",false) || owner(target) || isBotIdentity(target,event)) continue;
            targets.push_back(std::move(target));
        }
        if (targets.empty()) throw InputError("Não encontrei membros que possam ser removidos. Donos, admins e o bot estão protegidos.");
        Text message="*✅ Membros removidos:*";
        Json mentions=Json::array();
        for (const auto& target : targets) {
            wa.request({{"op","remove"},{"chat",chat},{"actors",target.value("ids",std::vector<Text>{})}});
            const auto id=mentionId(target,target.value("ids",std::vector<Text>{}).front());
            mentions.push_back(id);
            message+="\n➜ @"+id.substr(0,id.find('@'));
        }
        wa.request({{"op","text"},{"chat",chat},{"id",event.value("id",Text{})},
            {"text",message},{"mentions",mentions}});
        return true;
    }
    if (adminChange) {
        if (!member.value("botAdmin",false)) throw InputError("O bot precisa ser administrador para alterar cargos.");
        std::vector<Text> candidates=event.value("mentions",std::vector<Text>{});
        for (const auto& id : {event.value("quotedSender",Text{}),event.value("quotedSenderAlt",Text{})})
            if (!id.empty() && std::find(candidates.begin(),candidates.end(),id)==candidates.end()) candidates.push_back(id);
        if (candidates.empty()) throw InputError("Marque alguém ou responda à mensagem com " + cfg.prefix() + cmd + ".");
        const auto target=roleFor(wa,chat,{candidates.front()});
        if (!target.value("known",false) || isBotIdentity(target,event))
            throw InputError("Não encontrei essa pessoa no grupo.");
        const bool promote=cmd=="promover";
        if (promote && target.value("admin",false)) throw InputError("Essa pessoa já é administradora.");
        if (!promote && !target.value("admin",false)) throw InputError("Essa pessoa já não é administradora.");
        if (!promote && owner(target)) throw InputError("Não posso rebaixar o dono do bot.");
        wa.request({{"op","participant_admin"},{"chat",chat},
            {"actors",target.value("ids",std::vector<Text>{})},
            {"action",promote ? "promote" : "demote"}});
        const auto id=mentionId(target,target.value("ids",std::vector<Text>{}).front());
        const auto notice=promote ? "✅ @"+id.substr(0,id.find('@'))+" agora é administrador." :
            "✅ @"+id.substr(0,id.find('@'))+" não é mais administrador.";
        wa.request({{"op","text"},{"chat",chat},{"id",event.value("id",Text{})},
            {"text",notice},{"mentions",Json::array({id})}});
        return true;
    }
    if (welcomeToggle) {
        bool enabled=false;
        update(chat,[&](Json& policy) { policy["bemvindo"] = enabled = toggle(policy.value("bemvindo",false),lower(arg)); });
        reply(event,enabled ? "*Boas-vindas ativadas neste grupo ✅*" : "*Boas-vindas desativadas neste grupo ❌*");
        return true;
    }
    if (welcomeCaption) {
        if (arg.empty()) throw InputError("Escreva o texto após o comando.");
        if (arg.size()>1800) throw InputError("Mensagem muito longa. Use até 1800 caracteres.");
        const auto key=(cmd=="legendabv" ? "legendabv" : cmd=="legendasaiu" ? "legendasaiu" : "descricaoBv");
        update(chat,[&](Json& policy) { if (lower(arg)=="limpar") policy.erase(key); else policy[key]=arg; });
        reply(event,lower(arg)=="limpar" ? "*Texto removido ✅*" : "*Texto de boas-vindas salvo ✅*");
        return true;
    }
    if (welcomeMedia) {
        const bool removeMedia = cmd=="rmbv" || cmd=="removerbv" || cmd=="deletebv";
        if (removeMedia) {
            wa.request({{"op","welcome_media_clear"},{"chat",chat}});
            reply(event,"*Mídia de boas-vindas removida ✅*");
        } else {
            auto sourceId=event.value("id",Text{});
            const auto quoted=event.value("quote",Json::object());
            if (quoted.is_object() && !quoted.value("id",Text{}).empty()) sourceId=quoted.value("id",Text{});
            const auto saved=wa.request({{"op","welcome_media_set"},{"chat",chat},{"sourceId",sourceId}});
            reply(event,"*Mídia de boas-vindas salva ✅*\nTipo: " + saved.value("kind",Text{"mídia"}) + ".");
        }
        return true;
    }
    if (warningCommand) {
        if (warningMode) {
            const auto current = state(chat);
            const auto before = current.value("advertencia",false);
            const auto enabled = toggle(before,arg);
            const auto antiWordMode = current.value("antipalavrao",Json::object());
            const bool otherWordMode = current.value("antipalavrao2",false) ||
                (antiWordMode.is_object() && antiWordMode.value("active",false));
            if (enabled && !before && otherWordMode)
                throw InputError("Desative o antipalavrão deste grupo antes de ativar a advertência.");
            if (enabled && !member.value("botAdmin",false))
                throw InputError("O bot precisa ser administrador para apagar mensagens e remover membros.");
            update(chat,[&](Json& policy) {
                policy["advertencia"] = enabled;
                if (!policy.contains("warningLimit")) policy["warningLimit"] = 3;
                if (!policy.contains("warningWords") || !policy["warningWords"].is_array())
                    policy["warningWords"] = Json::array();
                if (!policy.contains("warningRecords") || !policy["warningRecords"].is_array())
                    policy["warningRecords"] = Json::array();
            });
            reply(event,enabled
                ? "*☠️ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ ᴀᴛɪᴠᴀᴅᴀꜱ ✅*\n\n➜ ᴍᴇɴꜱᴀɢᴇɴꜱ ᴄᴏᴍ ᴛᴇʀᴍᴏꜱ ᴅᴀ ʟɪꜱᴛᴀ ꜱᴇʀᴀ̃ᴏ ᴀᴘᴀɢᴀᴅᴀꜱ.\n➜ ᴀᴏ ᴀᴛɪɴɢɪʀ ᴏ ʟɪᴍɪᴛ, ᴏ ᴍᴇᴍʙʀᴏ ꜱᴇʀᴀ́ ʀᴇᴍᴏᴠɪᴅᴏ.*"
                : "*☠️ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ ᴅᴇꜱᴀᴛɪᴠᴀᴅᴀꜱ ❌*");
            return true;
        }
        if (warningLimit) {
            if (arg.empty()) {
                reply(event,"*☠️ ʟɪᴍɪᴛᴇ ᴀᴛᴜᴀʟ: " + std::to_string(warnings::limit(state(chat))) +
                    " ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ.*\n➜ ᴘᴀʀᴀ ᴀʟᴛᴇʀᴀʀ: *" + cfg.prefix() + "setadv 5*");
                return true;
            }
            uint64_t value{};
            const auto parsed = std::from_chars(arg.data(),arg.data()+arg.size(),value);
            if (parsed.ec != std::errc{} || parsed.ptr != arg.data()+arg.size() || value == 0 || value > 9007199254740991ULL)
                throw InputError("Use um número inteiro maior que zero. Exemplo: " + cfg.prefix() + "setadv 5");
            update(chat,[&](Json& policy) { policy["warningLimit"] = value; });
            reply(event,"*☠️ ʟɪᴍɪᴛᴇ ᴀʟᴛᴇʀᴀᴅᴏ ᴘᴀʀᴀ " + std::to_string(value) + " ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ ✅*");
            return true;
        }
        if (warningWords) {
            if (arg.empty()) throw InputError("Use palavras separadas por espaço ou frases separadas por vírgula.");
            std::vector<Text> changed;
            update(chat,[&](Json& policy) {
                if (!policy.contains("warningWords") || !policy["warningWords"].is_array())
                    policy["warningWords"] = Json::array();
                if (cmd == "addpalavrasadv") changed = warnings::addWords(policy["warningWords"],arg);
                else if (cmd == "delpalavrasadv") changed = warnings::removeWords(policy["warningWords"],arg);
                else if (cmd == "addfraseadv") changed = warnings::addPhrases(policy["warningWords"],arg);
                else changed = warnings::removePhrases(policy["warningWords"],arg);
            });
            if (changed.empty()) {
                reply(event,"*☠️ ɴᴇɴʜᴜᴍᴀ ᴀʟᴛᴇʀᴀᴄ̧ᴀ̃ᴏ ɴᴀ ʟɪꜱᴛᴀ ᴅᴇ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀꜱ.*");
                return true;
            }
            const bool adding = cmd.starts_with("add");
            Text response = "*☠️ " + Text(adding ? "ᴀᴅɪᴄɪᴏɴᴀᴅᴀꜱ" : "ʀᴇᴍᴏᴠɪᴅᴀꜱ") + " " +
                std::to_string(changed.size()) + " ᴇɴᴛʀᴀᴅᴀ(ꜱ) ✅*";
            for (const auto& item : changed) response += "\n➜ " + item;
            reply(event,response);
            return true;
        }
        if (warningAdd || warningDel) {
            std::vector<Text> marked = event.value("mentions",std::vector<Text>{});
            std::vector<Text> quoted;
            for (const auto& id : {event.value("quotedSender",Text{}),event.value("quotedSenderAlt",Text{})})
                if (!id.empty() && std::find(quoted.begin(),quoted.end(),id) == quoted.end()) quoted.push_back(id);
            if (marked.size() > 1) throw InputError("Marque apenas uma pessoa ou responda à mensagem dela.");
            if (marked.empty() && quoted.empty())
                throw InputError("Marque uma pessoa ou responda à mensagem dela com " + cfg.prefix() + (warningAdd ? "addadv" : "deladv") + ".");

            Json target;
            Text fallback;
            if (!marked.empty()) {
                fallback = marked.front();
                target = roleFor(wa,chat,marked);
                if (!quoted.empty()) {
                    auto quotedRole = roleFor(wa,chat,quoted);
                    if (!shareIdentity(target,quotedRole))
                        throw InputError("A pessoa marcada é diferente do autor da mensagem citada.");
                    mergeRole(target,quotedRole);
                }
            } else {
                fallback = quoted.front();
                target = roleFor(wa,chat,quoted);
            }
            if (!target.value("known",false)) throw InputError("Essa pessoa não está neste grupo.");
            if (target.value("admin",false)) throw InputError("Administradores não recebem advertências.");
            if (owner(target) || isBotIdentity(target,event)) throw InputError("O dono e o próprio bot não recebem advertências.");
            const auto targetId = mentionId(target,fallback);
            auto ids = target.value("ids",std::vector<Text>{});
            if (warningAdd) {
                warnings::StrikeResult strike;
                update(chat,[&](Json& policy) { strike = warnings::add(policy,ids,event.value("id",Text{})); });
                if (!strike.ok) throw InputError("Não consegui identificar essa pessoa para registrar a advertência.");
                if (strike.duplicate) {
                    reply(event,"*☠️ ᴇꜱᴛᴀ ᴍᴇɴꜱᴀɢᴇᴍ ᴊᴀ́ ꜰᴏɪ ᴄᴏɴᴛᴀᴅᴀ.*");
                    return true;
                }
                const auto maxWarnings = warnings::limit(state(chat));
                bool removed = false;
                if (strike.count >= maxWarnings && member.value("botAdmin",false)) {
                    try {
                        wa.request({{"op","remove"},{"chat",chat},{"actors",strike.ids}});
                        removed = true;
                        update(chat,[&](Json& policy) { warnings::remove(policy,strike.ids); });
                    } catch (const std::exception& error) {
                        std::cerr << "Advertência: falha ao remover membro: " << error.what() << '\n';
                    }
                }
                Text response = "*☠️ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀ ᴀᴅɪᴄɪᴏɴᴀᴅᴀ ✅*\n\n➜ ᴍᴇᴍʙʀᴏ: @" +
                    targetId.substr(0,targetId.find('@')) + "\n➜ " + warningLabel(strike.count,maxWarnings);
                if (removed) response += "\n*ʟɪᴍɪᴛᴇ ᴀᴛɪɴɢɪᴅᴏ. ᴍᴇᴍʙʀᴏ ʀᴇᴍᴏᴠɪᴅᴏ.*";
                else if (strike.count >= maxWarnings) response += "\n*⚠️ ʟɪᴍɪᴛᴇ ᴀᴛɪɴɢɪᴅᴏ, ᴍᴀꜱ ɴᴀ̃ᴏ ᴄᴏɴꜱᴇɢᴜɪ ʀᴇᴍᴏᴠᴇʀ. ᴄᴏɴꜰɪʀᴍᴇ ǫᴜᴇ ᴏ ʙᴏᴛ ᴇ́ ᴀᴅᴍ.*";
                wa.request({{"op","text"},{"chat",chat},{"id",event.value("id",Text{})},
                    {"text",response},{"mentions",Json::array({targetId})}});
                return true;
            }

            std::vector<Text> parameters;
            std::istringstream words(arg);
            for (Text value; words >> value;)
                if (!value.starts_with('@')) parameters.push_back(value);
            std::optional<uint64_t> amount = 1;
            if (parameters.size() > 1) throw InputError("Use " + cfg.prefix() + "deladv @pessoa 2 ou " + cfg.prefix() + "deladv @pessoa todas.");
            if (!parameters.empty()) {
                const auto value = lower(parameters.front());
                if (value == "todas" || value == "todos") amount.reset();
                else {
                    uint64_t parsed{};
                    const auto result = std::from_chars(value.data(),value.data()+value.size(),parsed);
                    if (result.ec != std::errc{} || result.ptr != value.data()+value.size() || parsed == 0)
                        throw InputError("Quantidade inválida. Use um número maior que zero ou *todas*.");
                    amount = parsed;
                }
            }
            warnings::ReductionResult reduction;
            update(chat,[&](Json& policy) { reduction = warnings::remove(policy,ids,amount); });
            if (!reduction.ok) throw InputError("Essa pessoa não tem advertências neste grupo.");
            const auto maxWarnings = warnings::limit(state(chat));
            const auto response = "*☠️ ᴀᴅᴠᴇʀᴛᴇ̂ɴᴄɪᴀ ʀᴇᴍᴏᴠɪᴅᴀ ✅*\n\n➜ ᴍᴇᴍʙʀᴏ: @" +
                targetId.substr(0,targetId.find('@')) + "\n➜ ʀᴇᴍᴏᴠɪᴅᴀꜱ: *" +
                std::to_string(reduction.removed) + "*\n➜ ʀᴇꜱᴛᴀᴍ: *" +
                std::to_string(reduction.remaining) + "/" + std::to_string(maxWarnings) + "*";
            wa.request({{"op","text"},{"chat",chat},{"id",event.value("id",Text{})},
                {"text",response},{"mentions",Json::array({targetId})}});
            return true;
        }
    }
    if (aiOn || aiOff) {
        if (aiOn && !fs::is_regular_file(cfg.aiKeyFile))
            throw InputError("A IA ainda está sem chave configurada.");
        const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        update(chat, [&](Json& policy) {
            if (aiOff) policy.erase("aiSince");
            else if (!policy.contains("aiSince")) policy["aiSince"] = now;
        });
        reply(event, aiOn
            ? "*IA do Zwone ativada neste grupo.*\nMencione o bot ou chame por Zwone, bot ou Jarvis. O bot guarda até 200 mensagens do grupo e usa as 20 mais recentes como contexto no Gemini quando responde."
            : "*IA do Zwone desativada neste grupo.*");
        return true;
    }
    if (prefixCommand) {
        if (cmd == "multiprefixo" || cmd == "multiprefix") {
            bool enabled{};
            update(chat,[&](Json& policy) {
                if (!policy.contains("prefixos") || !policy["prefixos"].is_array() || policy["prefixos"].empty())
                    policy["prefixos"] = Json::array({cfg.prefix()});
                policy["multiprefix"] = enabled = toggle(policy.value("multiprefix",false),arg);
            });
            reply(event,enabled ? "*Multiprefixo ativado ✅*\nUse add_prefixo para adicionar outro sinal."
                                : "*Multiprefixo desativado ❌*");
        } else {
            if (arg.size() != 1 || !std::isgraph(static_cast<unsigned char>(arg[0])) ||
                std::isalnum(static_cast<unsigned char>(arg[0])))
                throw InputError("Use um único símbolo. Exemplo: " + cfg.prefix() + "add_prefixo +");
            const bool adding = cmd == "add_prefixo";
            update(chat,[&](Json& policy) {
                if (!policy.value("multiprefix",false))
                    throw InputError("Ative antes com " + cfg.prefix() + "multiprefixo 1.");
                if (!policy.contains("prefixos") || !policy["prefixos"].is_array() || policy["prefixos"].empty())
                    policy["prefixos"] = Json::array({cfg.prefix()});
                auto& list = policy["prefixos"];
                const auto found = std::find(list.begin(),list.end(),arg);
                if (adding) {
                    if (found != list.end()) throw InputError("Esse prefixo já está na lista.");
                    if (list.size() >= 12) throw InputError("Limite de 12 prefixos por grupo.");
                    list.push_back(arg);
                } else {
                    if (found == list.end()) throw InputError("Esse prefixo não está na lista.");
                    if (list.size() == 1) throw InputError("Deixe pelo menos um prefixo no grupo.");
                    list.erase(found);
                }
            });
            reply(event,adding ? "Prefixo " + arg + " adicionado ✅" : "Prefixo " + arg + " removido ✅");
        }
        return true;
    }
    const bool autoSticker = rule != toggles.end() && rule->second == "autosticker";
    const bool disablingStatus = rule != toggles.end() && rule->second == "antistatus" &&
        state(chat).value("antistatus",false);
    if (!autoSticker && !disablingStatus && (rule == toggles.end() || rule->second != "brincadeiras") &&
        !member.value("botAdmin", false)) throw InputError("O bot precisa ser administrador.");

    if (cmd == "grupo") {
        if (arg != "a" && arg != "f") throw InputError(cfg.prefix() + "grupo a abre e " + cfg.prefix() + "grupo f fecha.");
        {
            std::lock_guard guard(changes);
            setting(chat, arg == "f");
        }
        reply(event, arg == "f" ? "🔒 Grupo fechado." : "🔓 Grupo aberto.");
        return true;
    }
    if (schedule || autoMode) {
        const Text key = cmd.starts_with("fechar") ? "close" : "open";
        if (schedule) {
            if (!std::regex_match(arg, timePattern))
                throw InputError("Use " + cfg.prefix() + cmd + " HH:MM.");
            const Text time = arg.size() == 4 ? "0" + arg : arg;
            update(chat, [&](Json& policy) {
                const bool enabled = policy.contains(key) ? policy[key].value("enabled", true) : true;
                policy[key] = {{"time",time},{"enabled",enabled},{"lastDay",""}};
            });
            reply(event, "Horário salvo para " + time + ".");
        } else {
            bool enabled{};
            update(chat, [&](Json& policy) {
                if (!policy.contains(key)) throw InputError("Defina o horário com " + cfg.prefix() +
                    (key == "close" ? "fechargp" : "abrirgp") + " HH:MM.");
                auto& job = policy[key];
                job["enabled"] = enabled = toggle(job.value("enabled", false), arg);
            });
            reply(event, enabled ? "Horário automático ativado." : "Horário automático desativado.");
        }
        return true;
    }

    bool active{};
    update(chat, [&](Json& policy) {
        if (rule->second == "antimedia") {
            const Text before = policy.value("antimedia", Text("off"));
            const Text mode = arg == "noban" ? "delete" : arg == "ban" ? "remove" :
                toggle(before != "off", arg) ? "delete" : "off";
            active = mode != "off";
            policy["antimedia"] = mode;
        } else {
            active = toggle(policy.value(rule->second, false), arg);
            policy[rule->second] = active;
        }
    });
    if (rule->second == "antistatus")
        reply(event, active
            ? "*✅ ᴀɴᴛɪ-ꜱᴛᴀᴛᴜꜱ ᴀᴛɪᴠᴀᴅᴏ. ǫᴜᴇᴍ ᴍᴇɴᴄɪᴏɴᴀʀ ᴏ ɢʀᴜᴘᴏ ɴᴏ ꜱᴛᴀᴛᴜꜱ ꜱᴇʀᴀ́ ʀᴇᴍᴏᴠɪᴅᴏ.*"
            : "*❌ ᴀɴᴛɪ-ꜱᴛᴀᴛᴜꜱ ᴅᴇꜱᴀᴛɪᴠᴀᴅᴏ ɴᴇꜱᴛᴇ ɢʀᴜᴘᴏ.*");
    else reply(event, cmd + (active ? " ativado ✅" : " desativado 🚫"));
    return true;
}

bool Groups::gamesEnabled(const Text& chat) {
    return group(chat) && state(chat).value("brincadeiras",false);
}
int64_t Groups::aiSince(const Text& chat) {
    return group(chat) ? state(chat).value("aiSince",int64_t{}) : 0;
}

bool Groups::consumePursuit(const Json& event) {
    const auto chat=event.value("chat",Text{});
    if (!group(chat) || event.value("fromMe",false) || event.value("kind",Text{})!="text" ||
        trim(event.value("text",Text{})).empty() || !event.value("mentions",std::vector<Text>{}).empty()) return false;
    const auto policy=state(chat);
    const auto target=policy.value("aiPursuit",Json::object());
    if (!target.is_object() || target.value("remaining",0)<=0) return false;
    const auto aliases=target.value("aliases",std::vector<Text>{});
    const auto sender=event.value("sender",Text{});
    const auto alternate=event.value("senderAlt",Text{});
    if (std::find(aliases.begin(),aliases.end(),sender)==aliases.end() &&
        std::find(aliases.begin(),aliases.end(),alternate)==aliases.end()) return false;
    bool consumed=false;
    update(chat,[&](Json& current) {
        const auto active=current.value("aiPursuit",Json::object());
        if (!active.is_object() || active.value("remaining",0)<=0) return;
        const auto activeAliases=active.value("aliases",std::vector<Text>{});
        if (std::find(activeAliases.begin(),activeAliases.end(),sender)==activeAliases.end() &&
            std::find(activeAliases.begin(),activeAliases.end(),alternate)==activeAliases.end()) return;
        consumed=true;
        const int remaining=active.value("remaining",0)-1;
        if (remaining<=0) current.erase("aiPursuit");
        else current["aiPursuit"]["remaining"]=remaining;
    });
    return consumed;
}

bool Groups::autoStickerEnabled(const Text& chat) {
    return group(chat) && state(chat).value("autosticker", false);
}

void Groups::joined(const Json& event) {
    const auto chat=event.value("chat",Text{});
    if (!group(chat)) return;
    const auto policy=state(chat);
    if (!policy.value("bemvindo",false)) return;
    const auto participants=event.value("participants",std::vector<Text>{});
    if (participants.empty()) return;
    const auto templateText=policy.value("legendabv",Text("Bem-vindo, @usuario! 👋"));
    const auto description=policy.value("descricaoBv",Text{});
    for (const auto& id : participants) {
        if (id.empty() || id.find('@')==Text::npos) continue;
        Text caption=templateText;
        const auto label="@"+id.substr(0,id.find('@'));
        const auto substitute=[&](const Text& key,const Text& value) {
            for (size_t pos=0;(pos=caption.find(key,pos))!=Text::npos;pos+=value.size())
                caption.replace(pos,key.size(),value);
        };
        const bool hasMention=caption.find("@usuario")!=Text::npos || caption.find("{usuario}")!=Text::npos;
        substitute("@usuario",label);
        substitute("{usuario}",label);
        if (!hasMention) caption=label+"\n"+caption;
        substitute("{descricao}",description);
        if (!description.empty() && templateText.find("{descricao}")==Text::npos) caption+="\n\n"+description;
        wa.request({{"op","welcome_send"},{"chat",chat},{"text",caption},{"mentions",Json::array({id})}});
    }
}

bool Groups::muted(const Json& event) {
    const auto chat = event.value("chat", Text{});
    if (!group(chat) || event.value("fromMe", false)) return false;
    std::lock_guard guard(lock);
    const auto policy = rules.find(chat);
    if (policy == rules.end()) return false;
    const auto entries = policy->find("mutes");
    return entries != policy->end() && mutes::active(*entries,
        {event.value("sender", Text{}), event.value("senderAlt", Text{})});
}

bool Groups::moderate(const Json& event) {
    const auto chat = event.at("chat").get<Text>();
    if (!group(chat) || event.value("fromMe",false)) return false;
    if (muted(event)) {
        try { wa.request({{"op","delete"},{"chat",chat},{"id",event.at("id")}}); }
        catch (const std::exception& error) { std::cerr << "Mute: " << error.what() << '\n'; }
        return true;
    }
    const auto policy = state(chat);
    const auto mode = policy.value("antimedia", Text("off"));
    const bool badMedia = mode != "off" && mediaMessage(event.value("kind", Text{}));
    const auto text = event.value("text",Text{});
    const bool badLink = policy.value("antilink", false) &&
        std::regex_search(text, linkPattern);
    const auto warningWords = policy.value("warningWords",Json::array());
    const bool badWord = policy.value("advertencia",false) && warnings::contains(text,warningWords);
    if (!badMedia && !badLink && !badWord) return false;

    const auto actor = roleFor(wa,chat,{event.value("sender",Text{}),event.value("senderAlt",Text{})});
    if (!actor.value("known", false) || !actor.value("botAdmin", false) ||
        actor.value("admin", false) || owner(actor) || isBotIdentity(actor,event)) return false;
    const auto ids = actor.value("ids",std::vector<Text>{});
    const auto displayId = mentionId(actor,event.value("sender",Text{}));

    if (badMedia) {
        wa.request({{"op","delete"},{"chat",chat},{"id",event.at("id")}});
        if (mode == "remove") wa.request({{"op","remove"},{"chat",chat},{"actors",ids}});
        return true;
    }

    warnings::StrikeResult strike;
    update(chat,[&](Json& current) {
        strike = warnings::add(current,ids,event.value("id",Text{}));
    });
    if (!strike.ok || strike.duplicate) return true;
    const auto maxWarnings = warnings::limit(state(chat));

    bool deleted = false;
    try {
        wa.request({{"op","delete"},{"chat",chat},{"id",event.at("id")}});
        deleted = true;
    } catch (const std::exception& error) {
        std::cerr << "Advertência: falha ao apagar mensagem: " << error.what() << '\n';
    }

    const Text reason = badLink ? "ʟɪɴᴋ ᴘʀᴏɪʙɪᴅᴏ" : "ᴘᴀʟᴀᴠʀᴀ ᴘʀᴏɪʙɪᴅᴀ";
    Text notice = "*⚠️ @" + displayId.substr(0,displayId.find('@')) + " — " + reason + ".*\n";
    notice += deleted ? "*ᴍᴇɴꜱᴀɢᴇᴍ ᴀᴘᴀɢᴀᴅᴀ.*\n" : "*ɴᴀ̃ᴏ ᴄᴏɴꜱᴇɢᴜɪ ᴀᴘᴀɢᴀʀ ᴀ ᴍᴇɴꜱᴀɢᴇᴍ.*\n";
    notice += warningLabel(strike.count,maxWarnings);
    const bool reachedLimit = strike.count >= maxWarnings;
    if (reachedLimit) notice += "\n*ʟɪᴍɪᴛᴇ ᴀᴛɪɴɢɪᴅᴏ. ʀᴇᴍᴏᴠᴇɴᴅᴏ...*";
    try {
        wa.request({{"op","text"},{"chat",chat},{"id",event.value("id",Text{})},
            {"text",notice},{"mentions",Json::array({displayId})}});
    } catch (const std::exception& error) {
        std::cerr << "Advertência: falha ao avisar: " << error.what() << '\n';
    }
    if (reachedLimit) {
        try {
            wa.request({{"op","remove"},{"chat",chat},{"actors",strike.ids}});
            update(chat,[&](Json& current) { warnings::remove(current,strike.ids); });
        } catch (const std::exception& error) {
            std::cerr << "Advertência: falha ao remover membro: " << error.what() << '\n';
            try {
                wa.request({{"op","text"},{"chat",chat},{"text",
                    "*⚠️ ɴᴀ̃ᴏ ᴄᴏɴꜱᴇɢᴜɪ ʀᴇᴍᴏᴠᴇʀ ᴏ ᴍᴇᴍʙʀᴏ. ᴄᴏɴꜰɪʀᴍᴇ ǫᴜᴇ ᴏ ʙᴏᴛ ᴇ́ ᴀᴅᴍ.*"}});
            } catch (...) {}
        }
    }
    return true;
}

void Groups::call(const Json& event) {
    const auto chat = event.value("chat", Text{});
    if (!group(chat)) return;
    const auto policy = state(chat);
    const Text rule = event.value("voice", false) ? "antichatvoice" : "anticall2";
    if (!policy.value(rule, false)) return;
    auto actor = wa.request({{"op","role"},{"chat",chat},{"actor",event.at("sender")}});
    if (!actor.value("known", false) || actor.value("admin", false) || owner(actor) ||
        !actor.value("botAdmin", false)) return;
    wa.request({{"op","remove"},{"chat",chat},{"actor",event.at("sender")}});
}

void Groups::statusMention(const Json& event) {
    const auto chat = event.value("chat",Text{});
    if (!group(chat) || event.value("statusId",Text{}).empty() ||
        !state(chat).value("antistatus",false)) return;
    auto actor = wa.request({{"op","role"},{"chat",chat},{"actor",event.at("sender")}});
    if (!actor.value("known",false) && !event.value("senderAlt",Text{}).empty())
        actor = wa.request({{"op","role"},{"chat",chat},{"actor",event.at("senderAlt")}});
    if (!actor.value("known",false)) return;
    const auto target = actor.value("participantId",Text{});
    if (target.empty()) return;
    const auto marked = "@" + target.substr(0,target.find('@'));
    const auto notice = [&](const Text& text) {
        wa.request({{"op","text"},{"chat",chat},{"text",text},
            {"mentions",Json::array({target})}});
    };
    if (actor.value("admin",false)) {
        notice("*☠️ ᴀɴᴛɪ-ꜱᴛᴀᴛᴜꜱ ᴀᴛɪᴠᴏ, ᴍᴀꜱ " + marked +
            " ᴇ́ ᴀᴅᴍɪɴɪꜱᴛʀᴀᴅᴏʀ ᴇ ᴇꜱᴛᴀ́ ᴘʀᴏᴛᴇɢɪᴅᴏ.*");
        return;
    }
    if (owner(actor)) {
        notice("*☠️ ᴀɴᴛɪ-ꜱᴛᴀᴛᴜꜱ ᴀᴛɪᴠᴏ, ᴍᴀꜱ " + marked +
            " ᴇ́ ᴅᴏɴᴏ ᴅᴏ ʙᴏᴛ ᴇ ᴇꜱᴛᴀ́ ᴘʀᴏᴛᴇɢɪᴅᴏ.*");
        return;
    }
    if (!actor.value("botAdmin",false)) {
        wa.request({{"op","text"},{"chat",chat},{"text",
            "*⚠️ ᴏ ᴀɴᴛɪ-ꜱᴛᴀᴛᴜꜱ ᴅᴇᴛᴇᴄᴛᴏᴜ ᴀ ᴍᴇɴᴄ̧ᴀ̃ᴏ, ᴍᴀꜱ ᴏ ʙᴏᴛ ɴᴀ̃ᴏ ᴇ́ ᴀᴅᴍɪɴɪꜱᴛʀᴀᴅᴏʀ.*"}});
        return;
    }
    wa.request({{"op","remove"},{"chat",chat},{"actor",target}});
    notice("*☠️ ᴀɴᴛɪ-ꜱᴛᴀᴛᴜꜱ: " + marked +
        " ꜰᴏɪ ʀᴇᴍᴏᴠɪᴅᴏ ᴘᴏʀ ᴍᴇɴᴄɪᴏɴᴀʀ ᴏ ɢʀᴜᴘᴏ ɴᴏ ꜱᴛᴀᴛᴜꜱ.*");
}

void Groups::tick() {
    struct Job { Text chat; Text key; };
    const auto now = std::time(nullptr);
    std::tm local{};
    localtime_r(&now, &local);
    char day[12], hour[6];
    std::strftime(day, sizeof(day), "%Y-%m-%d", &local);
    std::strftime(hour, sizeof(hour), "%H:%M", &local);
    std::vector<Job> jobs;
    {
        std::lock_guard guard(lock);
        for (const auto& [chat, policy] : rules.items()) {
            for (const Text key : {"open","close"}) {
                const auto job = policy.value(key, Json::object());
                if (job.value("enabled", false) && job.value("time", Text{}) == hour &&
                    job.value("lastDay", Text{}) != day) jobs.push_back({chat,key});
            }
        }
    }
    for (const auto& job : jobs) {
        try {
            std::lock_guard guard(changes);
            const auto current = state(job.chat).value(job.key, Json::object());
            if (!current.value("enabled", false) || current.value("time", Text{}) != hour ||
                current.value("lastDay", Text{}) == day) continue;
            setting(job.chat, job.key == "close");
            update(job.chat, [&](Json& policy) {
                if (policy[job.key].value("time", Text{}) == hour) policy[job.key]["lastDay"] = day;
            });
            wa.request({{"op","text"},{"chat",job.chat},{"text",job.key == "close" ? "🔒 Grupo fechado." : "🔓 Grupo aberto."}});
        } catch (const std::exception& e) { std::cerr << "Agenda: " << e.what() << '\n'; }
    }
}
