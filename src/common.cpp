#include "common.hpp"
#include <algorithm>
#include <cctype>
#include <csignal>
#include <fcntl.h>
#include <fstream>
#include <openssl/rand.h>
#include <spawn.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

extern char** environ;
Text env(const char* name, Text fallback) {
    if (const char* value = std::getenv(name)) return value;
    return fallback;
}
Text trim(Text value) {
    const auto first = value.find_first_not_of(" \t\r\n");
    if (first == Text::npos) return {};
    return value.substr(first, value.find_last_not_of(" \t\r\n") - first + 1);
}
Text lower(Text value) {
    for (auto& ch : value) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    return value;
}
Text token() {
    unsigned char bytes[16];
    if (RAND_bytes(bytes, sizeof(bytes)) != 1) throw std::runtime_error("random");
    Text result;
    for (auto ch : bytes) {
        result += "0123456789abcdef"[ch >> 4];
        result += "0123456789abcdef"[ch & 15];
    }
    return result;
}
Temp::Temp(const fs::path& root) {
    Text pattern = (root / "job-XXXXXX").string();
    if (!mkdtemp(pattern.data())) throw std::runtime_error("tempdir");
    dir = pattern;
}
Temp::~Temp() {
    std::error_code error;
    fs::remove_all(dir, error);
}
Text fileBytes(const fs::path& file, size_t limit) {
    const auto size = fs::file_size(file);
    if (!size || size > limit) throw std::runtime_error("arquivo fora do limite");
    std::ifstream in(file, std::ios::binary);
    Text data(size, '\0');
    if (!in.read(data.data(), data.size())) throw std::runtime_error("leitura incompleta");
    return data;
}
void runProcess(const std::vector<Text>& args, std::chrono::seconds timeout, const fs::path& output) {
    std::vector<char*> argv;
    for (const auto& arg : args) argv.push_back(const_cast<char*>(arg.c_str()));
    argv.push_back(nullptr);
    posix_spawn_file_actions_t actions;
    if (posix_spawn_file_actions_init(&actions)) throw std::runtime_error("spawn init");
    auto cleanup = [&] { posix_spawn_file_actions_destroy(&actions); };
    if (posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0) ||
        posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, output.empty() ? "/dev/null" : output.c_str(),
                                          O_WRONLY | (output.empty() ? 0 : O_CREAT | O_TRUNC), 0600) ||
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0)) {
        cleanup();
        throw std::runtime_error("spawn files");
    }
    pid_t pid{};
    const int error = posix_spawnp(&pid, argv.front(), &actions, nullptr, argv.data(), environ);
    cleanup();
    if (error) throw std::runtime_error(args.front() + " indisponível");
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    int status{};
    for (;;) {
        auto result = waitpid(pid, &status, WNOHANG);
        if (result == pid) break;
        if (result < 0 && errno != EINTR) throw std::runtime_error("waitpid");
        if (std::chrono::steady_clock::now() >= deadline) {
            kill(pid, SIGKILL);
            while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
            throw std::runtime_error(args.front() + " excedeu o tempo");
        }
        std::this_thread::sleep_for(4ms);
    }
    const int code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
    if (code) throw ProcessError(args.front() + " falhou (código " + std::to_string(code) + ")",code);
}
