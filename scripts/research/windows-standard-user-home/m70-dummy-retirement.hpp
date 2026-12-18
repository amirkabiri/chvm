#pragma once
#include "../../windows-m70-native/transaction_io.hpp"
#include <string_view>

namespace retirement_fixture {
namespace native = chvm::m70_host;
namespace io = chvm::m70_io;
using native::Handle;
using native::need;
using native::win;

constexpr auto root_name = L"chvm-m70-retirement-fixture-v1";
constexpr auto ordinary_name = L"untouched-control";
constexpr auto complete_name = L"complete-dummy";
constexpr auto partial_name = L"partial-dummy";
constexpr auto payload_name = L"dummy-payload";
constexpr auto file_name = L"dummy-marker.txt";
constexpr auto ready_name = L"dummy-ready.receipt";
constexpr auto retired_name = L"dummy-retired.receipt";
constexpr std::string_view ordinary_bytes = "dummy ordinary control\n";
constexpr std::string_view marker_bytes = "dummy removable marker\n";
constexpr auto busy_access = FILE_SHARE_READ;
constexpr std::size_t id_width = 48;

enum class Phase { none, prepare, retire_only, cold_resume, remove_one, cold_refusal, inspect };
constexpr Phase parse(std::wstring_view arg) {
  if (arg == L"--m70-dummy-retirement-prepare") return Phase::prepare;
  if (arg == L"--m70-dummy-retirement-stop") return Phase::retire_only;
  if (arg == L"--m70-dummy-retirement-resume") return Phase::cold_resume;
  if (arg == L"--m70-dummy-retirement-partial") return Phase::remove_one;
  if (arg == L"--m70-dummy-retirement-refusal") return Phase::cold_refusal;
  if (arg == L"--m70-dummy-retirement-inspect") return Phase::inspect;
  return Phase::none;
}

struct Local {
  HLOCAL value = nullptr;
  ~Local() { if (value) LocalFree(value); }
  Local() = default;
  Local(const Local&) = delete;
  Local& operator=(const Local&) = delete;
};

static HANDLE open_root(const native::HostLease& host, bool create) {
  if (!create)
    return io::opened(host.local_app_data(), root_name, native::nt_open,
                      native::read_directory, true);
  Local sid, security;
  LPWSTR encoded = nullptr;
  win(ConvertSidToStringSidW(host.owner(), &encoded), "encode fixture owner");
  sid.value = encoded;
  const std::wstring policy = std::wstring(L"O:") + encoded + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" +
      encoded + L")";
  PSECURITY_DESCRIPTOR sd = nullptr;
  win(ConvertStringSecurityDescriptorToSecurityDescriptorW(policy.c_str(), SDDL_REVISION_1,
       &sd, nullptr), "build fixture-only protected root");
  security.value = sd;
  // A second prepare must fail. Never adopt an existing directory.
  return io::opened(host.local_app_data(), root_name, io::nt_create, io::directory_data,
                    true, native::hold_directory, sd);
}

static std::string id_text(const FILE_ID_INFO& id) {
  constexpr char hex[] = "0123456789abcdef";
  std::string result;
  for (int shift = 60; shift >= 0; shift -= 4)
    result.push_back(hex[(id.VolumeSerialNumber >> shift) & 15]);
  for (const unsigned char byte : id.FileId.Identifier) {
    result.push_back(hex[byte >> 4]);
    result.push_back(hex[byte & 15]);
  }
  return result;
}

static std::string prefix(const FILE_ID_INFO& root, const FILE_ID_INFO& wrapper,
                          const FILE_ID_INFO& payload, const FILE_ID_INFO& receipt,
                          const FILE_ID_INFO& ordinary) {
  return "chvm-dummy-retirement-v1:" + id_text(root) + ":" + id_text(wrapper) + ":" +
         id_text(payload) + ":" + id_text(receipt) + ":" + id_text(ordinary) + ":";
}

static std::string read(HANDLE file, std::size_t exact) {
  std::array<char, 512> buf{};
  need(exact < buf.size(), "fixed dummy content boundary");
  LARGE_INTEGER zero{};
  win(SetFilePointerEx(file, zero, nullptr, FILE_BEGIN), "rewind dummy fixture");
  DWORD got = 0;
  win(ReadFile(file, buf.data(), static_cast<DWORD>(exact + 1), &got, nullptr), "read dummy fixture");
  need(got == exact, "exact dummy content length");
  return {buf.data(), got};
}

static void write(HANDLE file, std::string_view bytes) {
  DWORD n = 0;
  win(WriteFile(file, bytes.data(), static_cast<DWORD>(bytes.size()), &n, nullptr), "write dummy fixture");
  need(n == bytes.size(), "complete dummy fixture write");
  win(FlushFileBuffers(file), "flush dummy fixture before admission");
  need(read(file, bytes.size()) == bytes, "dummy fixture round trip");
}

static void create_slot(HANDLE root, PSID owner, const FILE_ID_INFO& root_id, const FILE_ID_INFO& ordinary_id,
                        const wchar_t* name) {
  Handle wrapper(io::opened(root, name, io::nt_create, io::directory_data, true));
  const auto wrapper_id = io::admitted(wrapper.value, owner, root_id, true);
  Handle payload(io::opened(wrapper.value, payload_name, io::nt_create, io::directory_data, true));
  const auto payload_id = io::admitted(payload.value, owner, wrapper_id, true);
  Handle marker(io::opened(payload.value, file_name, io::nt_create, io::file_writer, false, busy_access));
  const auto leaf_id = io::admitted(marker.value, owner, payload_id, false);
  write(marker.value, marker_bytes);
  Handle ready(io::opened(wrapper.value, ready_name, io::nt_create, io::file_writer, false, busy_access));
  const auto ready_id = io::admitted(ready.value, owner, wrapper_id, false);
  write(ready.value, prefix(root_id, wrapper_id, payload_id, ready_id, ordinary_id) + id_text(leaf_id) + "\n");
}

static FILE_ID_INFO check_ordinary(HANDLE root, PSID owner, const FILE_ID_INFO& root_id) {
  Handle ordinary(io::opened(root, ordinary_name, native::nt_open, io::file_reader, false, busy_access));
  const auto before = io::admitted(ordinary.value, owner, root_id, false);
  need(read(ordinary.value, ordinary_bytes.size()) == ordinary_bytes &&
       native::identical(before, io::admitted(ordinary.value, owner, root_id, false)),
       "ordinary dummy control remains byte-exact");
  return before;
}

static bool exists(HANDLE root, const wchar_t* name, bool directory) {
  const auto item = io::attempt(root, name, native::nt_open,
      directory ? native::read_directory : io::file_reader, directory, io::shared);
  Handle hold(item.handle);
  const auto code = static_cast<DWORD>(item.status);
  if ((!hold.value || hold.value == INVALID_HANDLE_VALUE) &&
      (code == io::name_missing || code == io::path_missing)) return false;
  need(item.status >= 0 && hold.value && hold.value != INVALID_HANDLE_VALUE,
       "dummy fixture existence check must resolve or explicitly report missing", code);
  return true;
}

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

static void retire(HANDLE ready, HANDLE wrapper) {
  const auto proc = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile");
  need(proc != nullptr, "fixed dummy relative receipt rename API");
  io::NativeSetInformation set_info = nullptr;
  static_assert(sizeof(set_info) == sizeof(proc));
  std::memcpy(&set_info, &proc, sizeof(set_info));
  constexpr std::wstring_view name(retired_name);
  static_assert(name.size() < 64);
  io::NativeRenameInfo info{};
  info.replace_if_exists = FALSE;
  info.destination_directory = wrapper;
  info.name_size = static_cast<ULONG>(name.size() * sizeof(wchar_t));
  std::memcpy(info.name, name.data(), info.name_size);
  IO_STATUS_BLOCK result{};
  const auto state = set_info(ready, &result, &info, static_cast<ULONG>(sizeof(info)),
                              static_cast<FILE_INFORMATION_CLASS>(10));
  need(state >= 0, "same-object no-replace dummy tombstone rename", static_cast<DWORD>(state));
}

static void release_removed(Handle& handle) {
  FILE_DISPOSITION_INFO remove{TRUE};
  win(SetFileInformationByHandle(handle.value, FileDispositionInfo, &remove,
                                 static_cast<DWORD>(sizeof(remove))),
      "delete exactly one held dummy object");
  win(CloseHandle(std::exchange(handle.value, INVALID_HANDLE_VALUE)), "release scoped dummy disposition");
}

static void run(Phase phase) {
  const auto host = native::HostLease::current_user();
  auto* owner = host.owner();
  const bool setup = phase == Phase::prepare;
  Handle root(open_root(host, setup));
  const auto root_id = io::admitted(root.value, owner, host.local_app_data_id(), true, true);
  constexpr auto lease_name = L"dummy-cleanup.lease";
  Handle lease(io::opened(root.value, lease_name, setup ? io::nt_create : native::nt_open,
                          io::file_reader, false, 0));
  io::admitted(lease.value, owner, root_id, false);
  LARGE_INTEGER lease_size{};
  win(GetFileSizeEx(lease.value, &lease_size), "read exclusive dummy lease size");
  need(lease_size.QuadPart == 0, "dummy lease has no persisted data");
  if (setup) {
    Handle file(io::opened(root.value, ordinary_name, io::nt_create, io::file_writer, false, busy_access));
    const auto ordinary_id = io::admitted(file.value, owner, root_id, false);
    write(file.value, ordinary_bytes);
    create_slot(root.value, owner, root_id, ordinary_id, complete_name);
    create_slot(root.value, owner, root_id, ordinary_id, partial_name);
    return;
  }
  const auto ordinary_id = check_ordinary(root.value, owner, root_id);

  const bool is_complete = phase == Phase::retire_only || phase == Phase::cold_resume;
  if (phase == Phase::inspect) io::absent(root.value, complete_name, true);
  const wchar_t* const slot_leaf = is_complete ? complete_name : partial_name;
  const bool should_retire = phase == Phase::retire_only || phase == Phase::remove_one;
  // Receipt rename adds an entry to the held wrapper. Match the proven
  // native commit's destination access/share; neither retire phase removes
  // the wrapper. Keep the DELETE-capable wrapper for cold removal only.
  const auto wrapper_access = should_retire ? io::directory_data :
      native::read_directory | (phase == Phase::cold_resume ? DELETE : 0U);
  const auto wrapper_share = should_retire ? native::hold_directory : busy_access;
  Handle wrapper(io::opened(root.value, slot_leaf, native::nt_open,
                           wrapper_access, true, wrapper_share));
  const auto wrapper_id = io::admitted(wrapper.value, owner, root_id, true);
  io::absent(wrapper.value, should_retire ? retired_name : ready_name, false);
  const wchar_t* const receipt_name = should_retire ? ready_name : retired_name;
  Handle receipt(io::opened(wrapper.value, receipt_name, native::nt_open,
                          io::file_reader | DELETE, false, busy_access));
  const auto receipt_id = io::admitted(receipt.value, owner, wrapper_id, false);
  Handle payload(io::opened(wrapper.value, payload_name, native::nt_open,
                          native::read_directory | DELETE, true, busy_access));
  const auto payload_id = io::admitted(payload.value, owner, wrapper_id, true);
  const auto expected_prefix = prefix(root_id, wrapper_id, payload_id, receipt_id, ordinary_id);
  const auto record = read(receipt.value, expected_prefix.size() + id_width + 1);
  need(record.starts_with(expected_prefix) && record.back() == '\n' &&
       record.substr(expected_prefix.size(), id_width).find_first_not_of("0123456789abcdef") == std::string::npos,
       "dummy receipt still binds the wrapper, payload and same receipt object");

  need(scan_held_directory(wrapper.value, 2, [&](std::wstring_view name, bool directory) {
    return directory ? name == payload_name : name == receipt_name;
  }), "dummy cleanup wrapper has no unexpected siblings");
  if (phase == Phase::inspect) {
    need(scan_held_directory(payload.value, 0, [](std::wstring_view, bool) { return false; }),
         "partial dummy state remains empty and quarantined");
    need(read(receipt.value, record.size()) == record, "partial dummy tombstone is unchanged");
    need(native::identical(ordinary_id, check_ordinary(root.value, owner, root_id)),
         "ordinary control retains the receipt-bound identity");
    return;
  }
  // Cold refusal enters the same recovery implementation as cold resume,
  // selecting only the other fixed test slot. Missing content is not adopted
  // as proof that a previous deletion was safe or complete.
  need(exists(payload.value, file_name, false), "dummy recovery requires complete held payload");
  need(scan_held_directory(payload.value, 1, [](std::wstring_view name, bool directory) {
    return !directory && name == file_name;
  }), "dummy cleanup payload has no unexpected siblings");

  Handle marker(io::opened(payload.value, file_name, native::nt_open,
                          io::file_reader | DELETE, false, busy_access));
  const auto leaf_id = io::admitted(marker.value, owner, payload_id, false);
  need(expected_prefix + id_text(leaf_id) + "\n" == record &&
       read(marker.value, marker_bytes.size()) == marker_bytes, "exact held dummy marker and receipt");
  if (should_retire) {
    retire(receipt.value, wrapper.value);
    io::absent(wrapper.value, ready_name, false);
    Handle rebound(io::opened(wrapper.value, retired_name, native::nt_open, io::file_reader, false, io::shared));
    need(native::identical(receipt_id, io::admitted(rebound.value, owner, wrapper_id, false)) &&
         read(rebound.value, record.size()) == record, "retirement preserves exact original receipt object");
  }
  if (phase == Phase::retire_only) return;
  release_removed(marker);
  io::absent(payload.value, file_name, false);
  if (phase == Phase::remove_one) return;
  release_removed(payload);
  io::absent(wrapper.value, payload_name, true);
  release_removed(receipt);
  io::absent(wrapper.value, retired_name, false);
  release_removed(wrapper);
  io::absent(root.value, slot_leaf, true);
  need(native::identical(ordinary_id, check_ordinary(root.value, owner, root_id)),
       "ordinary control retains the receipt-bound identity");
}

}  // namespace retirement_fixture
