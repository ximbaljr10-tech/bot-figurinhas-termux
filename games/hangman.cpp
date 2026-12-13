#include "game.hpp"
#include <algorithm>
#include <array>
#include <cctype>

namespace game {
namespace {
std::vector<Text> letters(const Text& word) {
    std::vector<Text> chars;
    for (size_t i=0;i<word.size();) {
        auto b=static_cast<unsigned char>(word[i]);
        const size_t count=b<128 ? 1 : (b&0xe0)==0xc0 ? 2 : (b&0xf0)==0xe0 ? 3 : 4;
        chars.push_back(word.substr(i,count));
        i+=count;
    }
    return chars;
}
Text fold(const Text& word) {
    static const std::array<std::pair<Text,char>, 50> accents{{
        {"á",'a'},{"à",'a'},{"â",'a'},{"ã",'a'},{"ä",'a'},{"Á",'a'},{"À",'a'},{"Â",'a'},{"Ã",'a'},{"Ä",'a'},
        {"é",'e'},{"ê",'e'},{"è",'e'},{"É",'e'},{"Ê",'e'},{"È",'e'},
        {"í",'i'},{"ì",'i'},{"î",'i'},{"Í",'i'},{"Ì",'i'},{"Î",'i'},
        {"ó",'o'},{"ô",'o'},{"õ",'o'},{"ò",'o'},{"ö",'o'},{"Ó",'o'},{"Ô",'o'},{"Õ",'o'},{"Ò",'o'},{"Ö",'o'},
        {"ú",'u'},{"ù",'u'},{"û",'u'},{"ü",'u'},{"Ú",'u'},{"Ù",'u'},{"Û",'u'},{"Ü",'u'},
        {"ç",'c'},{"Ç",'c'},{"ñ",'n'},{"Ñ",'n'},{"ë",'e'},{"Ë",'e'},{"ï",'i'},{"Ï",'i'},{"ý",'y'},{"Ý",'y'}
    }};
    Text result;
    for (const auto& ch : letters(word)) {
        auto item=std::find_if(accents.begin(),accents.end(),[&](const auto& pair){return pair.first==ch;});
        if (item!=accents.end()) result+=item->second;
        else result+=lower(ch);
    }
    return result;
}
bool hidden(const Text& letter, const Text& tried) {
    const auto key=fold(letter);
    return key.size()==1 && key[0]>='a' && key[0]<='z' && tried.find(key)==Text::npos;
}
Text drawing(const Json& value) {
    const auto word=letters(value.at("word"));
    const auto tried=value.value("tried",Text{});
    Text mask;
    for (const auto& ch:word) mask+=hidden(ch,tried) ? "_ " : ch+" ";
    const auto errors=value.value("errors",0);
    Text shown;
    for (char ch:tried) { if (!shown.empty()) shown+=", "; shown+=ch; }
    return "🎯 *Forca*\n\n*Tema:* " + value.at("theme").get<Text>() +
        "\n*Dica:* " + value.at("hint").get<Text>() +
        "\n\n```" + mask + "```\n\n❤️ *Chances:* " + std::to_string(6-errors) + "/6\n📝 *Letras usadas:* " +
        (shown.empty() ? "nenhuma" : shown) +
        "\n\n↩️ Responda a esta mensagem com uma letra. Ex.: *A*\nSe souber, chute a palavra inteira.";
}
}
Reply hangman(const Request& req, State& state) {
    auto value=state.load();
    if (req.command=="rv-forca") {
        if (!req.admin) return {"Só um administrador pode resetar a Forca."};
        state.clear();
        return {"Jogo da Forca resetado."};
    }
    if (req.command=="forca" && trim(req.arg).empty()) {
        if (!value.is_null()) return {drawing(value)};
        auto words=Json::parse(fileBytes(req.data/"forca.json",256*1024));
        const auto& choice=words.at(roll(words.size()));
        value={{"word",choice.at("plvr")},{"hint",choice.at("dica")},{"theme",choice.at("tema")},
               {"errors",0},{"tried",""}};
        state.save(value);
        return {drawing(value)};
    }
    if (value.is_null()) return {"Pra começar uma partida, mande *"+req.prefix+"forca*."};
    const auto guess=fold(trim(req.arg));
    if (guess.empty() || guess.size()>80 || guess.find_first_not_of("abcdefghijklmnopqrstuvwxyz -'")!=Text::npos ||
        guess.find_first_of("abcdefghijklmnopqrstuvwxyz")==Text::npos) return {"Digite uma letra ou arrisque a palavra inteira."};
    const auto word=value.at("word").get<Text>();
    const auto answer=fold(word);
    auto tried=value.at("tried").get<Text>();
    auto errors=value.at("errors").get<int>();
    if (guess==answer) {
        state.clear();
        return {"🎉 " + mention(req.sender) + " acertou! A palavra era *"+word+"*.",{req.sender}};
    }
    if (guess.size()==1) {
        if (tried.find(guess)!=Text::npos) return {drawing(value)+"\n\nEssa letra já foi usada. Escolha outra!"};
        tried+=guess;
    }
    if (guess.size()>1 || answer.find(guess)==Text::npos) ++errors;
    const auto chars=letters(word);
    if (std::none_of(chars.begin(),chars.end(),[&](const auto& c){ return hidden(c,tried); })) {
        state.clear();
        return {"🎉 Palavra completa! Era *"+word+"*."};
    }
    if (errors>=6) {
        state.clear();
        return {"💥 Fim de jogo. A palavra era *"+word+"*."};
    }
    value["tried"]=tried;
    value["errors"]=errors;
    state.save(value);
    return {drawing(value) + (guess.size()==1 && answer.find(guess)!=Text::npos ?
        "\n\n✅ Boa! Essa letra está na palavra." : "\n\n❌ Esse chute não foi. Tente outro!")};
}
}
