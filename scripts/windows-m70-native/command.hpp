#pragma once
#include <optional>
#include <string_view>

namespace chvm::m70_helper {

enum class Intent { install, locate };

// No accepted options, paths, versions, environment selectors or launch.
// Only the exact protocol operation is accepted, once.
constexpr std::optional<Intent> parse(std::wstring_view verb) noexcept {
  if (verb == L"install-m70") return Intent::install;
  if (verb == L"locate-m70") return Intent::locate;
  return std::nullopt;
}

constexpr std::optional<Intent> parse_process_args(
    int argc, const wchar_t* const* argv) noexcept {
  return argc == 2 && argv && argv[1] ? parse(argv[1]) : std::nullopt;
}

}  // namespace chvm::m70_helper
