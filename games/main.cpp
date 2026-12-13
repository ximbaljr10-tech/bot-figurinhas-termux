#include "game.hpp"
#include <iostream>

int main(int argc, char** argv) {
    if (argc != 4) return 1;
    try {
        const auto input=Json::parse(fileBytes(argv[1],128*1024));
        const game::Request req{
            input.at("game"),input.at("arg"),input.at("prefix"),input.at("chat"),input.at("sender"),input.at("senderAlt"),
            input.at("bio"),input.value("groupName",Text{}),input.at("mentions"),input.at("members"),
            input.at("admin"),input.at("enabled"),argv[3]
        };
        game::Reply result;
        if (req.command=="jogodavelha" || req.command=="move" || req.command=="rv") {
            game::State state(argv[2],req.chat,"velha");
            result=game::board(req,state);
        } else if (req.command=="forca" || req.command=="r-f" || req.command=="rv-forca") {
            game::State state(argv[2],req.chat,"forca");
            result=game::hangman(req,state);
        } else result=game::stateless(req);
        std::cout << Json{{"text",result.text},{"mentions",result.mentions},{"image",result.image}}.dump() << '\n';
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 2;
    }
}
