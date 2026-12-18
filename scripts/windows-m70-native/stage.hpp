#pragma once
#include "transaction_io.hpp"
#include "m70-staging-inventory.hpp"
#include <bcrypt.h>

namespace chvm::m70_native {
using m70_host::Handle;
using m70_host::need;
using m70_host::win;
using m70_host::read_directory;
using m70_host::single_leaf;
using m70_host::nt_open;
using m70_io::nt_create;
using m70_io::shared;
namespace inventory = chvm::m70_staging;

struct Sha256 {
  BCRYPT_HASH_HANDLE value = nullptr;
  Sha256() {
    need(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &value, nullptr, 0,
                          nullptr, 0, 0) >= 0, "create staged file SHA-256");
  }
  ~Sha256() { if (value) BCryptDestroyHash(value); }
  Sha256(const Sha256&) = delete;
  Sha256& operator=(const Sha256&) = delete;
};

struct Measurement {
  FILE_ID_INFO identity;
  std::uint64_t bytes;
  std::array<char, 64> digest;
  std::unique_ptr<Handle> held;
};

static std::wstring fixed_leaf(std::string_view name) {
  std::wstring wide;
  for (const char raw : name) {
    const auto ch = static_cast<unsigned char>(raw);
    need(ch >= 32 && ch <= 126, "reviewed staged name is ASCII");
    wide.push_back(static_cast<wchar_t>(ch));
  }
  need(single_leaf(wide), "reviewed staged member is a direct leaf");
  return wide;
}

static Measurement measure_opened(std::unique_ptr<Handle> file, const FILE_ID_INFO& anchor,
                                  PSID user, const inventory::File& spec) {
  const auto before = m70_io::admitted(file->value, user, anchor, false);
  LARGE_INTEGER file_size{}, start{};
  win(GetFileSizeEx(file->value, &file_size), "check staged file length by handle");
  need(file_size.QuadPart >= 0 && static_cast<std::uint64_t>(file_size.QuadPart) == spec.bytes,
       "staged file length matches written bytes");
  win(SetFilePointerEx(file->value, start, nullptr, FILE_BEGIN), "rewind same staged file");
  Sha256 hash;
  std::array<unsigned char, 65536> bytes{};
  std::uint64_t measured = 0;
  while (measured < spec.bytes) {
    const auto ask = static_cast<DWORD>((std::min)(spec.bytes - measured,
                                   static_cast<std::uint64_t>(bytes.size())));
    DWORD received = 0;
    win(ReadFile(file->value, bytes.data(), ask, &received, nullptr),
        "read back the exact opened staged member");
    need(received > 0 && received <= ask, "read all written staged bytes");
    need(BCryptHashData(hash.value, bytes.data(), received, 0) >= 0,
         "hash same-handle readback");
    measured += received;
  }
  DWORD extra = 0;
  win(ReadFile(file->value, bytes.data(), 1, &extra, nullptr), "check exact readback tail");
  need(extra == 0 && m70_host::identical(before, m70_io::admitted(file->value, user, anchor, false)),
       "held staged member identity and end offset stayed exact");
  std::array<unsigned char, 32> raw{};
  need(BCryptFinishHash(hash.value, raw.data(), static_cast<ULONG>(raw.size()), 0) >= 0,
       "finish same-handle SHA-256");
  constexpr char hex[] = "0123456789abcdef";
  Measurement out{before, measured, {}, std::move(file)};
  for (std::size_t i = 0; i < raw.size(); ++i) {
    out.digest[2 * i] = hex[raw[i] >> 4];
    out.digest[2 * i + 1] = hex[raw[i] & 15];
  }
  need(std::string_view(out.digest.data(), out.digest.size()) == spec.sha256,
       "staged readback matches the reviewed member SHA-256");
  return out;
}

// The entry reader is confined to one input member; it never chooses a
// destination. Established earlier than this boundary: archive attestation,
// complete held staging ancestry, and authority to abandon a partial stage.
template<class Read>
static Measurement write_one(HANDLE parent, const FILE_ID_INFO& expected_parent,
                             PSID user, const inventory::File& spec, Read&& read) {
  need(m70_host::identical(expected_parent, m70_io::admitted(parent, user, expected_parent, true)),
       "recheck held staged member parent");
  const auto member_leaf = fixed_leaf(spec.leaf);
  // Share only read: an existing leaf refuses, and no second writer or rename
  // is admitted during this member's write/verification.
  auto file = std::make_unique<Handle>(m70_io::opened(parent, member_leaf, nt_create,
      m70_io::file_reader | FILE_WRITE_DATA, false, FILE_SHARE_READ));
  const auto before = m70_io::admitted(file->value, user, expected_parent, false);
  std::array<unsigned char, 65536> bytes{};
  std::uint64_t total = 0;
  while (total < spec.bytes) {
    const auto ask = static_cast<DWORD>((std::min)(spec.bytes - total,
                                   static_cast<std::uint64_t>(bytes.size())));
    const DWORD received = read(bytes.data(), ask);
    need(received > 0 && received <= ask, "read only the remaining staged member bytes");
    DWORD written = 0;
    win(WriteFile(file->value, bytes.data(), received, &written, nullptr),
        "write staged member through the held file");
    need(written == received, "staged member write was complete");
    total += written;
  }
  need(read(bytes.data(), 1) == 0, "staged member stream has no trailing bytes");
  win(FlushFileBuffers(file->value), "flush admitted staged member");
  need(m70_host::identical(before, m70_io::admitted(file->value, user, expected_parent, false)),
       "original native staged file was still held before readback");
  return measure_opened(std::move(file), expected_parent, user, spec);
}

// Held NTFS enumeration only; input names never choose a destination.
// Bound both the buffer and the number of kernel entries, and use a fresh
// restart scan before admitting any tree snapshot.
template<class Observe>
static bool scan_held_directory(HANDLE descriptor, std::size_t max_entries, Observe&& observe) {
  alignas(8) std::array<unsigned char, 4096> out{};
  auto info = FileIdBothDirectoryRestartInfo;
  std::size_t observed = 0;
  for (unsigned call = 0; call < 32; ++call) {
    if (!GetFileInformationByHandleEx(descriptor, info, out.data(), static_cast<DWORD>(out.size()))) {
      return GetLastError() == ERROR_NO_MORE_FILES && observed == max_entries;
    }
    info = FileIdBothDirectoryInfo;
    std::size_t offset = 0;
    for (;;) {
      constexpr auto fixed_bytes = offsetof(FILE_ID_BOTH_DIR_INFO, FileName);
      if (offset > out.size() - fixed_bytes) return false;
      const auto* entry = reinterpret_cast<const FILE_ID_BOTH_DIR_INFO*>(out.data() + offset);
      const auto len = static_cast<std::size_t>(entry->FileNameLength);
      const auto next = static_cast<std::size_t>(entry->NextEntryOffset);
      if (len == 0 || len % sizeof(wchar_t) || len > 255 * sizeof(wchar_t) ||
          len > out.size() - offset - fixed_bytes ||
          (next != 0 && (next % 8 || next < fixed_bytes + len || next > out.size() - offset)))
        return false;
      const std::wstring_view name(entry->FileName, len / sizeof(wchar_t));
      if (name != L"." && name != L"..") {
        if (++observed > max_entries || (entry->FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
            !observe(name, (entry->FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0)) return false;
      }
      if (next == 0) break;
      offset += next;
    }
  }
  return false;
}

enum class ReadbackAccess { read_only, removal_preflight };

class Stage {
 public:
  Stage(HANDLE stage_root, const FILE_ID_INFO& stage_id, PSID user, bool writing,
        ReadbackAccess readback = ReadbackAccess::read_only)
      : root_(stage_root), user_(user), root_id_(stage_id), readback_(readback) {
    need(!writing || readback_ == ReadbackAccess::read_only,
         "M70 preflight cannot stage writes");
    need(m70_host::identical(root_id_, m70_io::admitted(root_, user_, root_id_, true)),
         "stage is the exact admitted held root");
    for (std::size_t i = 0; i < parents_.size(); ++i) {
      const auto directory_leaf = fixed_leaf(inventory::directory_name(kParents[i]));
      const bool preflight = readback_ == ReadbackAccess::removal_preflight;
      const auto access = writing ? m70_io::directory_data :
          read_directory | (preflight ? DELETE : 0U);
      parents_[i] = std::make_unique<Handle>(m70_io::opened(
          root_, directory_leaf, nt_open, access, true,
          preflight ? FILE_SHARE_READ : m70_host::hold_directory));
      parent_ids_[i] = m70_io::admitted(parents_[i]->value, user_, root_id_, true);
      need(!m70_host::identical(parent_ids_[i], root_id_), "held staged child is not the stage root");
      for (std::size_t j = 0; j < i; ++j)
        need(!m70_host::identical(parent_ids_[i], parent_ids_[j]), "held staged children are distinct");
    }
  }

  template<class Read>
  void write(std::string_view name, std::uint64_t declared_bytes, Read&& read) {
    need(!failed_ && readback_ == ReadbackAccess::read_only,
         "stage already refused or reserved for read-only removal preflight");
    // Sticky across exceptions including open, content and identity failure.
    failed_ = true;
    const auto slot = state_.reserve(name, declared_bytes);
    need(slot.has_value(), "reserve reviewed M70 file slot");
    const auto& spec = inventory::kFiles[*slot];
    HANDLE parent = root_;
    auto parent_id = root_id_;
    if (spec.parent != inventory::Parent::root) {
      const auto it = std::find(kParents.begin(), kParents.end(), spec.parent);
      need(it != kParents.end(), "reviewed M70 parent has an admitted handle");
      const auto i = static_cast<std::size_t>(it - kParents.begin());
      parent = parents_[i]->value;
      parent_id = parent_ids_[i];
    }
    auto out = write_one(parent, parent_id, user_, spec, std::forward<Read>(read));
    need(state_.verify_written(*slot, out.bytes, std::string_view(out.digest.data(), out.digest.size())),
         "record independently measured staged member");
    held_members_[*slot] = std::move(out.held);
    failed_ = false;
  }

  // A transport selects bytes only. Position determines the fixed native slot.
  // No source member names, declared sizes, destination paths or executable
  // instructions are represented in the stream.
  template<class Read>
  void consume_reviewed_spool(Read&& read) {
    constexpr std::array<unsigned char, 8> magic{'C', 'H', 'V', 'M', '7', '0', 'S', '1'};
    try {
      std::array<unsigned char, 8> observed{};
      DWORD count = 0;
      while (count < static_cast<DWORD>(observed.size())) {
        const auto wanted = static_cast<DWORD>(observed.size()) - count;
        const DWORD received = read(observed.data() + count, wanted);
        need(received > 0 && received <= wanted, "read exact M70 spool framing");
        count += received;
      }
      need(observed == magic, "approve only the exact M70 spool protocol");
      for (const auto& spec : inventory::kFiles) {
        const auto parent = inventory::directory_name(spec.parent);
        std::string compiled_name(parent);
        if (!parent.empty()) compiled_name += '/';
        compiled_name += spec.leaf;
        auto remaining = spec.bytes;
        write(compiled_name, spec.bytes, [&](unsigned char* bytes, DWORD capacity) -> DWORD {
          if (remaining == 0) return 0;  // EOF of this slot, not end of spool.
          const auto limit = static_cast<DWORD>((std::min)(remaining, static_cast<std::uint64_t>(capacity)));
          const DWORD received = read(bytes, limit);
          need(received <= limit, "fixed spool slot cannot exceed its compiled length");
          remaining -= received;
          return received;
        });
        need(remaining == 0, "fixed spool slot was read to its exact boundary");
      }
      unsigned char trailing = 0;
      need(read(&trailing, 1) == 0, "M70 spool contains no extra bytes");
      qualify_tree();
    } catch (...) {
      failed_ = true;  // Never authorize a receipt with a rejected spool.
      throw;
    }
  }

  // Fresh reader never writes to the wrapper. The complete closed inventory
  // is remeasured by confined read handles before accepting any receipt.
  void rehash_existing() {
    need(!failed_ && !state_.complete(), "cold M70 qualification starts unused");
    failed_ = true;
    for (std::size_t i = 0; i < inventory::kFiles.size(); ++i) {
      const auto& spec = inventory::kFiles[i];
      const auto name = fixed_leaf(spec.leaf);
      const auto group = inventory::directory_name(spec.parent);
      std::string compiled_name(group);
      if (!group.empty()) compiled_name += '/';
      compiled_name += spec.leaf;
      const auto slot = state_.reserve(compiled_name, spec.bytes);
      need(slot && *slot == i, "cold validation reserves only the fixed ordinal");
      HANDLE parent = root_;
      auto parent_id = root_id_;
      if (spec.parent != inventory::Parent::root) {
        const auto it = std::find(kParents.begin(), kParents.end(), spec.parent);
        need(it != kParents.end(), "cold validation has only fixed held parents");
        const auto idx = static_cast<std::size_t>(it - kParents.begin());
        parent = parents_[idx]->value;
        parent_id = parent_ids_[idx];
      }
      auto file = std::make_unique<Handle>(m70_io::opened(parent, name, nt_open,
                                      m70_io::file_reader |
                                        (readback_ == ReadbackAccess::removal_preflight ? DELETE : 0U),
                                      false, FILE_SHARE_READ));
      auto measured = measure_opened(std::move(file), parent_id, user_, spec);
      need(state_.verify_written(*slot, measured.bytes,
                                 std::string_view(measured.digest.data(), measured.digest.size())),
           "cold native held measurement matches the exact reviewed slot");
      held_members_[*slot] = std::move(measured.held);
    }
    failed_ = false;
  }

  // Digest over a version-scoped fixed order of Windows identities. All
  // entries individually passed the reviewed content digest, and their
  // admitted handles still exclude other writers at the time of this read.
  std::string held_identity_digest() const {
    need(complete(), "record only complete held M70 evidence");
    Sha256 hash;
    auto add = [&](HANDLE value) {
      FILE_ID_INFO item{};
      win(GetFileInformationByHandleEx(value, FileIdInfo, &item, static_cast<DWORD>(sizeof(item))),
          "measure held M70 identity for the receipt");
      auto* volume = reinterpret_cast<unsigned char*>(&item.VolumeSerialNumber);
      need(BCryptHashData(hash.value, volume, static_cast<ULONG>(sizeof(item.VolumeSerialNumber)), 0) >= 0 &&
           BCryptHashData(hash.value, item.FileId.Identifier,
               static_cast<ULONG>(sizeof(item.FileId.Identifier)), 0) >= 0,
           "bind held M70 object identity to stationary record");
    };
    add(root_);
    for (const auto& parent : parents_) add(parent->value);
    for (const auto& member : held_members_) add(member->value);
    std::array<unsigned char, 32> result{};
    need(BCryptFinishHash(hash.value, result.data(), static_cast<ULONG>(result.size()), 0) >= 0,
         "finalize stationary M70 identity digest");
    constexpr char hex[] = "0123456789abcdef";
    std::string encoded;
    for (const auto byte : result) {
      encoded += hex[byte >> 4];
      encoded += hex[byte & 15];
    }
    return encoded;
  }

  // Coverage alone is not admission. Verify the complete exact held tree
  // before the stationary transaction is allowed to prepare its receipt.
  void qualify_tree() {
    need(complete(), "all native M70 writes passed same-handle measurements");
    failed_ = true;  // A disputed tree cannot be reused for a later receipt.
    need(m70_host::identical(root_id_, m70_io::admitted(root_, user_, root_id_, true)),
         "M70 held root identity stayed exact");
    qualify_children(root_, root_id_, inventory::Parent::root);
    for (std::size_t i = 0; i < kParents.size(); ++i) {
      qualify_children(parents_[i]->value, parent_ids_[i], kParents[i]);
    }
    failed_ = false;
  }

  bool complete() const { return !failed_ && state_.complete(); }

 private:
  friend struct HeldPostOrder;
  friend class ManagedLaunchReady;
  void qualify_children(HANDLE directory, const FILE_ID_INFO& expected_directory,
                        inventory::Parent group) const {
    need(m70_host::identical(expected_directory, m70_io::admitted(directory, user_, root_id_, true)),
         "M70 held directory identity stayed exact");
    constexpr auto count = inventory::kFiles.size();
    std::array<bool, count> seen_files{};
    std::array<bool, kParents.size()> seen_directories{};
    std::size_t expected_count = group == inventory::Parent::root ? kParents.size() : 0;
    for (const auto& spec : inventory::kFiles)
      if (spec.parent == group) ++expected_count;

    const bool complete_listing = scan_held_directory(directory, expected_count,
        [&](std::wstring_view kernel_name, bool is_directory) {
      if (is_directory) {
        if (group != inventory::Parent::root) return false;
        for (std::size_t i = 0; i < kParents.size(); ++i) {
          const auto expected_name = fixed_leaf(inventory::directory_name(kParents[i]));
          if (kernel_name != expected_name) continue;
          if (seen_directories[i]) return false;
          seen_directories[i] = true;
          Handle rebound(m70_io::opened(directory, expected_name, nt_open, read_directory, true, shared));
          return m70_host::identical(parent_ids_[i], m70_io::admitted(rebound.value, user_, root_id_, true));
        }
        return false;
      }
      for (std::size_t slot = 0; slot < count; ++slot) {
        const auto& spec = inventory::kFiles[slot];
        if (group != spec.parent) continue;
        const auto expected_name = fixed_leaf(spec.leaf);
        if (kernel_name != expected_name) continue;
        if (seen_files[slot] || !held_members_[slot]) return false;
        seen_files[slot] = true;
        const auto original = m70_io::admitted(held_members_[slot]->value, user_, root_id_, false);
        Handle rebound(m70_io::opened(directory, expected_name, nt_open,
                                        m70_io::file_reader, false, shared));
        if (!m70_host::identical(original, m70_io::admitted(rebound.value, user_, root_id_, false)))
          return false;
        LARGE_INTEGER current_length{};
        win(GetFileSizeEx(rebound.value, &current_length), "read qualified M70 length by handle");
        return current_length.QuadPart >= 0 &&
               static_cast<std::uint64_t>(current_length.QuadPart) == spec.bytes;
      }
      return false;
    });
    need(complete_listing, "M70 held directory has exactly the reviewed objects and identities");
  }

  static constexpr std::array kParents{inventory::Parent::mei_preload,
      inventory::Parent::locales, inventory::Parent::swiftshader};
  HANDLE root_;
  PSID user_;
  FILE_ID_INFO root_id_;
  const ReadbackAccess readback_;
  std::array<std::unique_ptr<Handle>, kParents.size()> parents_{};
  std::array<FILE_ID_INFO, kParents.size()> parent_ids_{};
  std::array<std::unique_ptr<Handle>, inventory::kFiles.size()> held_members_{};
  inventory::Inventory state_;
  bool failed_ = false;
};


}  // namespace chvm::m70_native
