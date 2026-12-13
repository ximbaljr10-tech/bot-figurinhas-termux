#pragma once
#include "common.hpp"

bool isStatusCommand(const Text& command);
Text statusMessage(const Json& event);
