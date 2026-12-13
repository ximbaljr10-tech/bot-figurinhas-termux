#include "status.hpp"
#include <algorithm>
#include <cmath>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <unistd.h>

namespace {
const auto started = std::chrono::steady_clock::now();

Text formatUptime() {
    const auto seconds = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::steady_clock::now() - started).count();
    return std::to_string(seconds/3600) + "h " + std::to_string(seconds/60%60) + "m " +
        std::to_string(seconds%60) + "s";
}

double ramMiB(const fs::path& path) {
    std::ifstream proc(path);
    uint64_t pages{}, resident{};
    const auto pageSize = sysconf(_SC_PAGESIZE);
    if (!(proc >> pages >> resident) || pageSize <= 0) return 0;
    return static_cast<double>(resident) * static_cast<double>(pageSize) / (1024*1024);
}
}

bool isStatusCommand(const Text& command) {
    return command=="ping" || command=="pong" || command=="dados" ||
        command=="botstatus" || command=="statusbot";
}

Text statusMessage(const Json& event) {
    const auto now = std::chrono::system_clock::now();
    const auto sent = event.value("timestampSeconds",0.0);
    const auto seconds = std::chrono::duration<double>(now.time_since_epoch()).count();
    const auto age = seconds - sent;
    const auto coreRam = ramMiB("/proc/self/statm");
    const auto parent = std::to_string(getppid());
    const auto connectorRam = env("YESTE_CONNECTOR_PID") == parent ? ramMiB("/proc/"+parent+"/statm") : 0.0;
    const auto today = std::chrono::system_clock::to_time_t(now);
    std::tm local{};
    localtime_r(&today,&local);
    std::ostringstream result;
    result << "🏓 *Pong!*\n\n⏱️ Velocidade: ";
    if (std::isfinite(sent) && sent > 0) result << std::fixed << std::setprecision(3) << std::max(0.0,age) << 's';
    else result << "indisponível";
    result << "\n⏰ Uptime: " << formatUptime() << "\n💾 RAM: ";
    if (coreRam > 0 && connectorRam > 0)
        result << std::fixed << std::setprecision(2) << coreRam + connectorRam << " MiB (C++ + Zapo)";
    else if (coreRam > 0) result << std::fixed << std::setprecision(2) << coreRam << " MiB (C++)";
    else result << "indisponível";
    result << "\n📅 " << std::put_time(&local,"%d/%m/%Y - %H:%M:%S");
    return result.str();
}
