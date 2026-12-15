#include "bot.hpp"
#include "alteradores.hpp"
#include "pool.hpp"
#include <csignal>
#include <curl/curl.h>
#include <fcntl.h>
#include <iostream>
#include <set>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

namespace {
void requireConfig(const Config& cfg) {
    if (cfg.prefix().empty() || cfg.prefix().size() > 5 || cfg.prefix().find_first_of(" \t\r\n") != Text::npos)
        throw std::runtime_error("Prefixo inválido");
    if (!fs::exists(cfg.renderer) || !fs::exists(cfg.videoRenderer)) throw std::runtime_error("Renderizador WebP indisponível");
    if (!fs::exists(cfg.games) || !fs::exists(cfg.gameData / "forca.json") || !fs::exists(cfg.gameData / "conselhos.json"))
        throw std::runtime_error("Módulo de brincadeiras indisponível");
}
}

int main(int argc, char** argv) {
    std::signal(SIGPIPE,SIG_IGN);
    umask(0077);
    try {
        Config cfg;
        requireConfig(cfg);
        if (argc == 2 && Text(argv[1]) == "--check") {
            std::cerr << "Configuração C++ válida\n";
            return 0;
        }
        fs::create_directories(cfg.state);
        int sessionLock = open((cfg.state / "core.lock").c_str(), O_CREAT | O_RDWR | O_CLOEXEC, 0600);
        if (sessionLock < 0 || flock(sessionLock,LOCK_EX | LOCK_NB) != 0)
            throw std::runtime_error("Já existe uma instância com este estado");
        if (curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) throw std::runtime_error("curl init");
        Transport wa;
        {
            Bot bot(cfg,wa);
            Pool urgent(2,64);
            Pool media(3,24);
            Pool reportEvents(1,32);
            std::unique_ptr<Pool> assistant;
            std::jthread schedule([&](std::stop_token stop) {
                while (!stop.stop_requested()) {
                    try { bot.tick(); }
                    catch (const std::exception& e) { std::cerr << e.what() << '\n'; }
                    for (int i = 0; i < 10 && !stop.stop_requested(); ++i)
                        std::this_thread::sleep_for(100ms);
                }
            });
            for (Text line; std::getline(std::cin,line);) {
                if (line.size() > 256 * 1024) continue;
                try {
                    const auto input = Json::parse(line);
                    if (input.contains("response")) { wa.receive(input); continue; }
                    if (input.value("event",Text{})=="local_panel") {
                        const auto cb=input.at("callbackId").get<Text>();
                        try {
                            Json data = Json::object();
                            if (input.contains("settings")) cfg.configure(input.at("settings"));
                            else data=bot.panel(input);
                            wa.respond({{"callbackId",cb},{"ok",true},{"data",data}});
                        } catch (const std::exception&) {
                            wa.respond({{"callbackId",cb},{"ok",false},{"error","Confira as opções e tente de novo."}});
                        }
                        continue;
                    }
                    if (!input.value("chat",Text{}).ends_with("@g.us")) continue;
                    const auto text = trim(input.value("text",Text{}));
                    static const std::set<Text> mediaCommands{
                        "s","st","stk","sticker","stiker","figurinha","toimg","tofig","cortar","corte","corta","recorte","dcortar","amassar"};
                    const auto event = input.value("event",Text{});
                    if (event.starts_with("report_") || event == "flood_strike") {
                        const auto callbackId=input.value("callbackId",Text{});
                        if (callbackId.empty()) continue;
                        if (!reportEvents.push([&bot,&wa,input,callbackId] {
                            try {
                                const auto result=bot.reportEvent(input);
                                wa.respond({{"callbackId",callbackId},{"ok",true},{"data",result}});
                            } catch (const std::exception& error) {
                                wa.respond({{"callbackId",callbackId},{"ok",false},{"error",Text(error.what()).substr(0,300)}});
                            }
                        })) wa.respond({{"callbackId",callbackId},{"ok",false},{"error","Fila de denúncias cheia."}});
                        continue;
                    }
                    const auto prefix = event == "message" ? bot.commandPrefix(input) : Text{};
                    const auto args = prefix.empty() ? Text{} : lower(trim(text.substr(prefix.size())));
                    const auto command = args.substr(0,args.find_first_of(" \t\r\n"));
                    const auto aiSince = event == "message" ? bot.observeAi(input, !prefix.empty()) : 0;
                    if (aiSince) {
                        if (!assistant) assistant = std::make_unique<Pool>(2,16);
                        if (assistant->push([&bot,input,aiSince] { bot.respondAi(input,aiSince); })) continue;
                    }
                    const bool slow = bot.shouldAutoSticker(input) ||
                        mediaCommands.contains(command) || alteradores::matches(command);
                    if (event == "message" || event == "group_join" || event == "call" ||
                        event == "status_mention" || event == "report_false") {
                        auto& queue = slow ? media : urgent;
                        if (!queue.push([&bot,input] { bot.event(input); })) std::cerr << "Fila cheia\n";
                    }
                } catch (const std::exception& e) { std::cerr << "Evento inválido: " << e.what() << '\n'; }
            }
            wa.close();
        }
        curl_global_cleanup();
        close(sessionLock);
    } catch (const std::exception& e) {
        std::cerr << "Inicialização: " << e.what() << '\n';
        return 1;
    }
}
