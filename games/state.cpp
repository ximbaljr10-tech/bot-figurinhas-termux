#include "game.hpp"
#include <ctime>
#include <fcntl.h>
#include <fstream>
#include <sys/file.h>
#include <unistd.h>

namespace game {
int64_t now() { return static_cast<int64_t>(std::time(nullptr)); }

State::State(const fs::path& directory, const Text& chat, const Text& table) {
    if (!chat.ends_with("@g.us") || chat.find_first_not_of("0123456789-") != chat.size()-5)
        throw std::runtime_error("grupo inválido");
    fs::create_directories(directory);
    path = directory/(chat+"."+table+".json");
    lock = open((directory/"state.lock").c_str(),O_CREAT|O_RDWR|O_CLOEXEC,0600);
    if (lock < 0) throw std::runtime_error("lock dos jogos");
    if (flock(lock,LOCK_EX)) {
        close(lock);
        throw std::runtime_error("lock dos jogos indisponível");
    }
}
State::~State() { if (lock >= 0) close(lock); }
Json State::load() const {
    if (!fs::exists(path)) return {};
    auto value = Json::parse(fileBytes(path,64*1024));
    if (value.value("expires",int64_t{}) <= now()) {
        clear();
        return {};
    }
    return value;
}
void State::save(Json state) const {
    state["expires"] = now() + 1800;
    auto tmp = path;
    tmp += ".pending";
    {
        std::ofstream out(tmp);
        out << state.dump();
        out.close();
        if (!out) throw std::runtime_error("não foi possível salvar a partida");
    }
    fs::rename(tmp,path);
}
void State::clear() const { fs::remove(path); }

std::mt19937& random() {
    static std::mt19937 generator{std::random_device{}()};
    return generator;
}
int roll(int limit) {
    if (limit <= 0) throw std::runtime_error("sorteio sem opções");
    return std::uniform_int_distribution<int>(0,limit-1)(random());
}
Text mention(const Text& jid) { return "@"+jid.substr(0,jid.find('@')); }
}
