#pragma once
#include "stage.hpp"

namespace chvm::m70_native {
using m70_host::hold_directory;

// Fixed private namespace. A second fresh slot can recover one interruption
// without inspecting, adopting, reopening for writes, or removing its data.
constexpr auto store_leaf = L"chvm-windows-x64-m70-v2";
constexpr auto lease_leaf = L"transaction.lease";
constexpr std::array<const wchar_t*, 2> slots{L"attempt-a", L"attempt-b"};
constexpr auto payload_root = L"held-payload";
constexpr auto pending_leaf = L"stationary-pending.receipt";

struct LocalAllocation {
  HLOCAL value = nullptr;
  ~LocalAllocation() { if (value) LocalFree(value); }
  LocalAllocation() = default;
  LocalAllocation(const LocalAllocation&) = delete;
  LocalAllocation& operator=(const LocalAllocation&) = delete;
};

static std::string id_text(const FILE_ID_INFO& id) {
  constexpr char hex[] = "0123456789abcdef";
  std::string out;
  for (int shift = 60; shift >= 0; shift -= 4)
    out.push_back(hex[(id.VolumeSerialNumber >> shift) & 15]);
  for (const unsigned char byte : id.FileId.Identifier) {
    out.push_back(hex[byte >> 4]);
    out.push_back(hex[byte & 15]);
  }
  return out;
}

static std::string read_exact(HANDLE file, std::size_t bytes) {
  std::array<char, 256> data{};
  need(bytes > 0 && bytes < data.size(), "bounded stationary receipt or payload length");
  LARGE_INTEGER zero{};
  win(SetFilePointerEx(file, zero, nullptr, FILE_BEGIN), "read stationary evidence from beginning");
  DWORD count = 0;
  win(ReadFile(file, data.data(), static_cast<DWORD>(bytes + 1), &count, nullptr),
      "read exact stationary evidence from admitted file");
  need(count == bytes, "stationary evidence has expected length and no trailing bytes");
  return std::string(data.data(), count);
}

static std::unique_ptr<Handle> create_pending(HANDLE wrapper, const FILE_ID_INFO& wrapper_id,
                                              PSID user, const std::string& record) {
  auto file = std::make_unique<Handle>(m70_io::opened(
      wrapper, pending_leaf, nt_create,
      m70_io::file_writer, false, FILE_SHARE_READ));
  const auto before = m70_io::admitted(file->value, user, wrapper_id, false);
  need(record.size() < 256, "fixed stationary record is bounded");
  DWORD count = 0;
  win(WriteFile(file->value, record.data(), static_cast<DWORD>(record.size()), &count, nullptr),
      "write pending receipt through exact held file");
  need(count == record.size(), "complete stationary receipt write");
  win(FlushFileBuffers(file->value), "flush stationary pending receipt");
  need(m70_host::identical(before, m70_io::admitted(file->value, user, wrapper_id, false)) &&
       read_exact(file->value, record.size()) == record, "same pending receipt object and exact bytes");
  return file;
}


static std::string make_record(const FILE_ID_INFO& store_id, const FILE_ID_INFO& wrapper, Stage& tree) {
  return "chvm-native-stationary-m70-v2:587811:" + id_text(store_id) + ":" +
         id_text(wrapper) + ":" + tree.held_identity_digest() + "\n";
}

static void qualify_wrapper(HANDLE wrapper, const FILE_ID_INFO& wrapper_id, PSID user) {
  need(m70_host::identical(wrapper_id, m70_io::admitted(wrapper, user, wrapper_id, true)),
       "exact inherited M70 attempt remains held");
  need(scan_held_directory(wrapper, 2, [](std::wstring_view name, bool directory) {
    return directory ? name == payload_root : name == m70_io::final_receipt_leaf;
  }), "committed wrapper contains only the exact payload and receipt");
}

static HANDLE open_store(const m70_host::HostLease& host, bool writing) {
  if (!writing) return m70_io::opened(host.local_app_data(), store_leaf, nt_open, read_directory, true);
  auto* user = host.owner();
  LocalAllocation sid, descriptor;
  LPWSTR encoded_owner = nullptr;
  win(ConvertSidToStringSidW(user, &encoded_owner), "encode exact M70 wrapper owner");
  sid.value = encoded_owner;
  const std::wstring sddl = std::wstring(L"O:") + encoded_owner +
    L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + encoded_owner + L")";
  PSECURITY_DESCRIPTOR policy = nullptr;
  win(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1,
      &policy, nullptr), "construct exact protected M70 wrapper security");
  descriptor.value = policy;
  // FILE_OPEN_IF applies the protected DACL only when creating the root. An
  // existing root is opened without replacing its object or access policy.
  constexpr ULONG open_if = 3;
  return m70_io::opened(host.local_app_data(), store_leaf, open_if,
                 m70_io::directory_data, true, hold_directory, policy);
}

static HANDLE take_lease(HANDLE store, PSID user, const FILE_ID_INFO& store_id, bool writing) {
  // FILE_READ_DATA with share-none serializes all admitted writers/readers.
  // It consumes no on-disk record and the OS drops the lease on process exit.
  constexpr ULONG open_if = 3;
  auto lease = std::make_unique<Handle>(m70_io::opened(store, lease_leaf,
          writing ? open_if : nt_open, m70_io::file_reader, false, 0));
  m70_io::admitted(lease->value, user, store_id, false);
  LARGE_INTEGER bytes{};
  win(GetFileSizeEx(lease->value, &bytes), "read fixed lease file length");
  need(bytes.QuadPart == 0, "lease contains no data");
  return std::exchange(lease->value, INVALID_HANDLE_VALUE);
}

struct Slot {
  Handle wrapper{INVALID_HANDLE_VALUE};
  FILE_ID_INFO id{};
  bool committed = false;
  FILE_ID_INFO receipt_id{};
};

static bool is_absent(const m70_io::OpenResult& result) {
  const auto code = static_cast<DWORD>(result.status);
  return (!result.handle || result.handle == INVALID_HANDLE_VALUE) &&
         (code == m70_io::name_missing || code == m70_io::path_missing);
}

static void examine_slot(Slot& slot, HANDLE store, const FILE_ID_INFO& store_id,
                         PSID user, const wchar_t* leaf) {
  const auto attempt = m70_io::attempt(store, leaf, nt_open, read_directory, true);
  slot.wrapper.value = attempt.handle;
  if (is_absent(attempt)) return;
  need(attempt.status >= 0 && attempt.handle && attempt.handle != INVALID_HANDLE_VALUE,
       "existing M70 attempt must be a held direct directory", static_cast<DWORD>(attempt.status));
  slot.id = m70_io::admitted(slot.wrapper.value, user, store_id, true);
  const auto record = m70_io::attempt(slot.wrapper.value, m70_io::final_receipt_leaf,
                                    nt_open, m70_io::file_reader, false, FILE_SHARE_READ);
  Handle receipt(record.handle);
  if (is_absent(record)) return;
  need(record.status >= 0 && record.handle && record.handle != INVALID_HANDLE_VALUE,
       "existing stationary receipt must be a held direct file", static_cast<DWORD>(record.status));
  slot.receipt_id = m70_io::admitted(receipt.value, user, slot.id, false);
  slot.committed = true;
}

template<class Read>
void install_transaction(const m70_host::HostLease& host, Read&& read) {
  auto* user = host.owner();
  Handle store(open_store(host, true));
  const auto store_id = m70_io::admitted(store.value, user, host.local_app_data_id(), true, true);
  Handle lease(take_lease(store.value, user, store_id, true));
  std::array<Slot, slots.size()> previous{};
  for (std::size_t i = 0; i < slots.size(); ++i)
    examine_slot(previous[i], store.value, store_id, user, slots[i]);
  need(!previous[0].committed && !previous[1].committed,
       "preserve existing committed M70 receipt; read it with locate instead");
  need(previous[1].wrapper.value == INVALID_HANDLE_VALUE || !previous[1].wrapper.value,
       "both M70 attempts are unavailable; keep existing bytes unchanged");
  const bool retry = previous[0].wrapper.value && previous[0].wrapper.value != INVALID_HANDLE_VALUE;
  Handle wrapper(m70_io::opened(store.value, slots[retry ? 1 : 0], nt_create,
                                m70_io::directory_data, true));
  const auto wrapper_id = m70_io::admitted(wrapper.value, user, store_id, true);
  if (retry) need(!m70_host::identical(wrapper_id, previous[0].id),
                  "recover only into a new distinct stationary wrapper");
  Handle payload(m70_io::opened(wrapper.value, payload_root, nt_create, m70_io::directory_data, true));
  const auto payload_id = m70_io::admitted(payload.value, user, wrapper_id, true);
  for (const auto group : {inventory::Parent::mei_preload, inventory::Parent::locales,
                          inventory::Parent::swiftshader}) {
    Handle child(m70_io::opened(payload.value, fixed_leaf(inventory::directory_name(group)),
        nt_create, m70_io::directory_data, true));
    m70_io::admitted(child.value, user, payload_id, true);
  }
  Stage tree(payload.value, payload_id, user, true);
  m70_io::absent(wrapper.value, m70_io::final_receipt_leaf, false);
  tree.consume_reviewed_spool(std::forward<Read>(read));
  auto pending = create_pending(wrapper.value, wrapper_id, user, make_record(store_id, wrapper_id, tree));
  const auto pending_id = m70_io::admitted(pending->value, user, wrapper_id, false);
  m70_io::absent(wrapper.value, m70_io::final_receipt_leaf, false);
  // Don’t publish while unreviewed siblings are present. Both normal entries
  // must be accounted for and the held payload isn't moved or released.
  need(scan_held_directory(wrapper.value, 2, [](std::wstring_view name, bool directory) {
    return directory ? name == payload_root : name == pending_leaf;
  }), "pending M70 wrapper contains only reviewed entries");
  if (retry) {
    need(m70_host::identical(previous[0].id, m70_io::admitted(previous[0].wrapper.value, user, store_id, true)),
         "prior incomplete M70 attempt remains held unchanged");
    m70_io::absent(previous[0].wrapper.value, m70_io::final_receipt_leaf, false);
  }
  const auto commit = m70_io::promote_receipt(pending->value, wrapper.value);
  need(commit.committed, "publish exact no-replace receipt", commit.code);
  Handle receipt(m70_io::opened(wrapper.value, m70_io::final_receipt_leaf, nt_open,
                               m70_io::file_reader, false, shared));
  need(m70_host::identical(pending_id, m70_io::admitted(receipt.value, user, wrapper_id, false)),
       "committed receipt is the original measured pending object");
  qualify_wrapper(wrapper.value, wrapper_id, user);
}

[[maybe_unused]] static void locate_transaction(const m70_host::HostLease& host) {
  auto* user = host.owner();
  Handle store(open_store(host, false));
  const auto store_id = m70_io::admitted(store.value, user, host.local_app_data_id(), true, true);
  Handle lease(take_lease(store.value, user, store_id, false));
  std::array<Slot, slots.size()> found{};
  for (std::size_t i = 0; i < slots.size(); ++i)
    examine_slot(found[i], store.value, store_id, user, slots[i]);
  need(found[0].committed != found[1].committed,
       "only one receipt-gated M70 attempt may be visible");
  if (found[1].committed)
    need(found[0].wrapper.value && found[0].wrapper.value != INVALID_HANDLE_VALUE,
         "the second M70 attempt must have an untouched predecessor");
  const auto& selected = found[found[0].committed ? 0 : 1];
  const auto& wrapper = selected.wrapper;
  const auto wrapper_id = selected.id;
  // A receipt is required before touching any payload bytes.
  Handle receipt(m70_io::opened(wrapper.value, m70_io::final_receipt_leaf, nt_open,
                                m70_io::file_reader, false, FILE_SHARE_READ));
  const auto before = m70_io::admitted(receipt.value, user, wrapper_id, false);
  qualify_wrapper(wrapper.value, wrapper_id, user);
  Handle payload(m70_io::opened(wrapper.value, payload_root, nt_open, read_directory, true));
  const auto payload_id = m70_io::admitted(payload.value, user, wrapper_id, true);
  Stage tree(payload.value, payload_id, user, false);
  tree.rehash_existing();
  tree.qualify_tree();
  const auto expected = make_record(store_id, wrapper_id, tree);
  need(read_exact(receipt.value, expected.size()) == expected &&
       m70_host::identical(before, m70_io::admitted(receipt.value, user, wrapper_id, false)),
       "cold receipt binds exact wrapper and independently rehashed M70 identities");
  qualify_wrapper(wrapper.value, wrapper_id, user);
}

// Test-harness entry point only. Request DELETE access up front, but never
// rename, mark for deletion, or write. Keep all verified handles through the
// whole check; a later removal transaction must acquire its own same-object
// holds and cannot treat this result as permission to reuse any path.
[[maybe_unused]] static void verify_removal_preflight(const m70_host::HostLease& host) {
  auto* user = host.owner();
  Handle store(open_store(host, false));
  const auto store_id = m70_io::admitted(store.value, user, host.local_app_data_id(), true, true);
  Handle lease(take_lease(store.value, user, store_id, false));
  std::array<Slot, slots.size()> found{};
  for (std::size_t i = 0; i < slots.size(); ++i)
    examine_slot(found[i], store.value, store_id, user, slots[i]);
  need(found[0].committed != found[1].committed,
       "removal preflight requires exactly one committed M70 slot");
  if (found[1].committed)
    need(found[0].wrapper.value && found[0].wrapper.value != INVALID_HANDLE_VALUE,
         "a committed second slot requires its untouched predecessor");
  const auto index = found[0].committed ? 0U : 1U;
  auto& selected = found[index];

  // The initial read-only wrapper handle disallows DELETE opens. Close only
  // that handle, then require the new held wrapper and receipt to be the
  // exact identities observed under the lease before inspecting any payload.
  const auto wrapper_id = selected.id;
  const auto receipt_id = selected.receipt_id;
  win(CloseHandle(std::exchange(selected.wrapper.value, INVALID_HANDLE_VALUE)),
      "drop selected read hold before reopening same M70 wrapper");
  Handle wrapper(m70_io::opened(store.value, slots[index], nt_open,
                                read_directory | DELETE, true, FILE_SHARE_READ));
  need(m70_host::identical(wrapper_id, m70_io::admitted(wrapper.value, user, store_id, true)),
       "removal preflight retains only the original committed wrapper");
  Handle receipt(m70_io::opened(wrapper.value, m70_io::final_receipt_leaf, nt_open,
                               m70_io::file_reader | DELETE, false, FILE_SHARE_READ));
  need(m70_host::identical(receipt_id, m70_io::admitted(receipt.value, user, wrapper_id, false)),
       "removal preflight retains only the originally observed receipt");
  qualify_wrapper(wrapper.value, wrapper_id, user);
  Handle payload(m70_io::opened(wrapper.value, payload_root, nt_open,
                                read_directory | DELETE, true, FILE_SHARE_READ));
  const auto payload_id = m70_io::admitted(payload.value, user, wrapper_id, true);
  Stage tree(payload.value, payload_id, user, false, ReadbackAccess::removal_preflight);
  tree.rehash_existing();
  tree.qualify_tree();
  const auto expected = make_record(store_id, wrapper_id, tree);
  need(read_exact(receipt.value, expected.size()) == expected &&
       m70_host::identical(receipt_id, m70_io::admitted(receipt.value, user, wrapper_id, false)),
       "removal preflight receipt binds the exact held payload identities");
  qualify_wrapper(wrapper.value, wrapper_id, user);
}

}  // namespace chvm::m70_native
