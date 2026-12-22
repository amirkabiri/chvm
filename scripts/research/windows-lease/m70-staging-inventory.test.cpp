#include "m70-staging-inventory.hpp"

using namespace chvm::m70_staging;

static_assert([] {
  // Independent expected total from the pinned reviewed inventory.
  std::uint64_t total = 0;
  for (const auto& file : kFiles) total += file.bytes;
  if (total != 314696605) return false;
  Inventory stage;
  for (const auto& file : kFiles) {
    std::array<char, 128> name{};
    std::size_t len = 0;
    if (file.parent != Parent::root) {
      for (char ch : directory_name(file.parent)) name[len++] = ch;
      name[len++] = '/';
    }
    for (char ch : file.leaf) name[len++] = ch;
    if (stage.complete()) return false;
    const auto slot = stage.reserve(std::string_view(name.data(), len), file.bytes);
    if (!slot || !stage.verify_written(*slot, file.bytes, file.sha256)) return false;
  }
  return stage.complete() && !stage.reserve("unknown", 0) && !stage.complete();
}());

static_assert([] {
  Inventory stage;
  const auto slot = stage.reserve("chrome.exe", 1741824);
  return slot && !stage.reserve("chrome.exe", 1741824) &&
         !stage.verify_written(*slot, 1741824, kFiles[*slot].sha256) && !stage.complete();
}());

static_assert([] {
  Inventory oversized, case_alias, bad_parent;
  return !oversized.reserve("chrome.exe", 1741825) &&
         !case_alias.reserve("Chrome.exe", 1741824) &&
         !bad_parent.reserve("locales/chrome.exe", 1741824);
}());

static_assert([] {
  Inventory bad_digest, short_write, unreserved, out_of_range, duplicate;
  const auto a = bad_digest.reserve("chrome.exe", 1741824);
  const auto b = short_write.reserve("chrome.exe", 1741824);
  const auto c = duplicate.reserve("chrome.exe", 1741824);
  return a && b && c && !bad_digest.verify_written(*a, 1741824, "") &&
         !short_write.verify_written(*b, 1741823, kFiles[*b].sha256) &&
         !unreserved.verify_written(0, kFiles[0].bytes, kFiles[0].sha256) &&
         !out_of_range.verify_written(kFiles.size(), 0, "") &&
         duplicate.verify_written(*c, 1741824, kFiles[*c].sha256) &&
         !duplicate.verify_written(*c, 1741824, kFiles[*c].sha256);
}());
