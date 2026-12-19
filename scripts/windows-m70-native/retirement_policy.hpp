#pragma once
#include <cstddef>
#include <optional>

namespace chvm::m70_retirement {

// Slot order is fixed. No fallback from a retired marker to an incomplete
// slot: the original authenticated tree remains in quarantine.
enum class SlotState { vacant, incomplete, ready, retired, disputed };
enum class Operation { install, locate_or_retire, inspect_retired };

constexpr SlotState classify(bool wrapper, bool ready, bool retired) noexcept {
  if ((!wrapper && (ready || retired)) || (ready && retired)) return SlotState::disputed;
  if (!wrapper) return SlotState::vacant;
  if (ready) return SlotState::ready;
  if (retired) return SlotState::retired;
  return SlotState::incomplete;
}

constexpr std::optional<std::size_t> select(Operation op, SlotState first, SlotState second) noexcept {
  using S = SlotState;
  if (op == Operation::install) {
    if (first == S::vacant && second == S::vacant) return 0;
    if (first == S::incomplete && second == S::vacant) return 1;
    return std::nullopt;
  }

  const auto required = op == Operation::locate_or_retire ? S::ready : S::retired;
  if (first == required && second == S::vacant) return 0;
  if (first == S::incomplete && second == required) return 1;
  return std::nullopt;
}

}  // namespace chvm::m70_retirement
