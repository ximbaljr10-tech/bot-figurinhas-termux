#include "game.hpp"
#include <algorithm>
#include <array>

namespace game {
namespace {
constexpr std::array<std::array<unsigned,3>,8> lines{{
    {0,1,2},{3,4,5},{6,7,8},{0,3,6},{1,4,7},{2,5,8},{0,4,8},{2,4,6}
}};
std::vector<Text> ids(const Json& state) { return {state.at("x"),state.at("o")}; }
bool actor(const Request& req, const Json& state, bool x) {
    const auto primary = state.at(x ? "x" : "o").get<Text>();
    const auto alt = state.value(x ? "xAlt" : "oAlt",Text{});
    return req.sender == primary || (!req.alternate.empty() && req.alternate == primary) ||
        (!alt.empty() && (req.sender == alt || req.alternate == alt));
}
Text grid(const Text& board) {
    static const std::array<Text,9> numbers{"1️⃣","2️⃣","3️⃣","4️⃣","5️⃣","6️⃣","7️⃣","8️⃣","9️⃣"};
    Text body;
    for (size_t i = 0; i < board.size(); ++i) {
        body += board[i] == 'X' ? "❌" : board[i] == 'O' ? "⭕" : numbers.at(i);
        if (i%3==2) body += '\n';
    }
    return body;
}
Reply status(const Json& value, const Text& prefix, bool alreadyPlaying = false) {
    const auto people = ids(value);
    const auto ready = value.value("ready",false);
    Text text;
    if (ready) {
        text = "*🎮ꮐ̸Ꭺ̸Ꮇ̸Ꭼ̸ Ꭰ̸Ꭺ̸ Ꮩ̸Ꭼ̸Ꮮ̸Ꮋ̸Ꭺ̸🕹️*\n\n";
        if (alreadyPlaying) text += "[❗] Alguém está jogando no momento...\n\n";
        text += people[0].empty() ? "" : mention(people[0]) + " VS " + mention(people[1]) +
            "\n\n❌ : " + mention(people[0]) + "\n⭕ : " + mention(people[1]) +
            "\n\nSua vez : " + mention(people[value.at("turn")=="X" ? 0 : 1]) +
            "\n\n" + grid(value.at("board")) +
            "\nCaso queira resetar o jogo, peça a um adm ou aos jogadores para usar " + prefix + "rv";
    } else {
        text = "*『📌ᎬᏕᏒᎬᏕᎪᏂᎠᏃ Ꭳ ᎣᏒᎣᏂᎬᏂᎲᎬ⚔️』*\n\n" +
            mention(people[0]) + " _está te desafiando para uma partida de jogo da velha..._\n" +
            "_[ " + mention(people[1]) + " ] Use *『S』* para aceitar ou *『N』* para não aceitar..._\n\n" +
            "Em caso de problemas, marque algum administrador para resetar o jogo com o comando " + prefix + "rv";
    }
    return {text,people};
}
}

Reply board(const Request& req, State& state) {
    auto value = state.load();
    if (req.command=="rv") {
        if (value.is_null()) return {"Não a nenhuma sessão em andamento..."};
        if (!req.admin && !actor(req,value,true) && !actor(req,value,false))
            return {"Só um jogador ou administrador pode resetar a partida."};
        state.clear();
        return {"Jogo da vovó resetado com sucesso nesse grupo!"};
    }
    if (req.command=="jogodavelha") {
        if (!value.is_null()) return status(value,req.prefix,true);
        if (req.targets.size()!=1) return {"Marque junto com o comando, o @ da pessoa que deseja desafiar.."};
        const auto opponent=req.targets.front();
        if (opponent==req.sender || opponent==req.alternate) return {"Escolha outra pessoa para jogar."};
        value={{"x",req.sender},{"xAlt",req.alternate},{"o",opponent},
            {"board","........."},{"turn","X"},{"ready",false}};
        state.save(value);
        return status(value,req.prefix);
    }
    if (value.is_null()) return {};
    if (!value.value("ready",false)) {
        if (!actor(req,value,false)) return {};
        if (req.arg=="n" || req.arg=="não" || req.arg=="nao" || req.arg=="no") {
            state.clear();
            return {"Desafio recusado.",ids(value)};
        }
        if (req.arg!="s" && req.arg!="sim" && req.arg!="ok") return {};
        value["ready"]=true;
        value["oAlt"]=req.sender==value.at("o").get<Text>() ? req.alternate : req.sender;
        state.save(value);
        return status(value,req.prefix);
    }
    if (req.arg.size()!=1 || req.arg.front()<'1' || req.arg.front()>'9') return {};
    const auto turn = value.at("turn").get<Text>().at(0);
    if (!actor(req,value,turn=='X')) return {};
    auto cells = value.at("board").get<Text>();
    if (cells.size()!=9) { state.clear(); return {"Partida inválida. Comece outra."}; }
    auto& cell=cells.at(static_cast<size_t>(req.arg.front()-'1'));
    if (cell!='.') return {"Essa casa já está ocupada."};
    cell=turn;
    const auto won=std::any_of(lines.begin(),lines.end(),[&](const auto& line) {
        return cells[line[0]]==turn && cells[line[1]]==turn && cells[line[2]]==turn;
    });
    if (won || cells.find('.')==Text::npos) {
        const auto people=ids(value);
        const auto result=won ? "🏆 " + mention(people[turn=='X' ? 0 : 1]) + " venceu!" : "🤝 Deu velha!";
        state.clear();
        return {grid(cells)+"\n"+result,won ? people : std::vector<Text>{}};
    }
    value["board"]=cells;
    value["turn"]=turn=='X' ? "O" : "X";
    state.save(value);
    return status(value,req.prefix);
}
}
