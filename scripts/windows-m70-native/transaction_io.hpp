#pragma once
#include "host_lease.hpp"

namespace chvm::m70_io {
using m70_host::Handle;
using m70_host::Failure;
using m70_host::ScopedSecurity;
using m70_host::need;
using m70_host::win;
using m70_host::check_handle;
using m70_host::read_directory;
using m70_host::hold_directory;
using m70_host::nt_open;
using m70_host::nt_open_relative;
using m70_host::single_leaf;
using m70_host::nt_synchronous_nonalert;
using m70_host::nt_open_reparse;
using m70_host::nt_directory;
constexpr ULONG nt_create = 2;
constexpr ULONG nt_regular = 0x40;
constexpr DWORD shared = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
constexpr DWORD name_missing = 0xC0000034;
constexpr DWORD path_missing = 0xC000003A;
constexpr ACCESS_MASK directory_data = read_directory | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
constexpr ACCESS_MASK file_reader = FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL;
constexpr ACCESS_MASK file_writer = file_reader | FILE_WRITE_DATA | DELETE;

struct OpenResult { HANDLE handle; NTSTATUS status; ULONG_PTR information; };

static OpenResult attempt(HANDLE root, const std::wstring& name, ULONG disposition,
                          ACCESS_MASK access, bool directory, DWORD sharing = hold_directory,
                          PSECURITY_DESCRIPTOR policy = nullptr) {
  need(single_leaf(name), "fixed single M70 transaction name");
  const auto bytes = static_cast<USHORT>(name.size() * sizeof(wchar_t));
  UNICODE_STRING leaf_name{bytes, bytes, const_cast<PWSTR>(name.c_str())};
  OBJECT_ATTRIBUTES attributes{};
  attributes.Length = static_cast<ULONG>(sizeof(attributes));
  attributes.RootDirectory = root;
  attributes.ObjectName = &leaf_name;
  attributes.SecurityDescriptor = policy;
  attributes.Attributes = 0x00000040;  // OBJ_CASE_INSENSITIVE
  IO_STATUS_BLOCK io{};
  HANDLE handle = INVALID_HANDLE_VALUE;
  const auto native = nt_open_relative();
  const auto status = native(&handle, access | SYNCHRONIZE, &attributes, &io, nullptr,
    FILE_ATTRIBUTE_NORMAL, sharing, disposition,
    nt_synchronous_nonalert | nt_open_reparse | (directory ? nt_directory : nt_regular),
    nullptr, 0);
  return {handle, status, io.Information};
}

static HANDLE opened(HANDLE root, const std::wstring& name, ULONG disposition,
                     ACCESS_MASK access, bool directory, DWORD sharing = hold_directory,
                     PSECURITY_DESCRIPTOR policy = nullptr) {
  const auto out = attempt(root, name, disposition, access, directory, sharing, policy);
  need(out.status >= 0 && out.handle && out.handle != INVALID_HANDLE_VALUE, "open fixed leaf through held transaction directory",
       static_cast<DWORD>(out.status));
  return out.handle;
}

static void absent(HANDLE root, const std::wstring& name, bool directory) {
  const auto out = attempt(root, name, nt_open, directory ? read_directory : file_reader, directory, shared);
  Handle close_if_present(out.handle);
  const auto status = static_cast<DWORD>(out.status);
  need((out.handle == INVALID_HANDLE_VALUE || !out.handle) && (status == name_missing || status == path_missing),
       "M70 transaction object is absent", status);
}

static FILE_ID_INFO admitted(HANDLE h, PSID user, const FILE_ID_INFO& anchor,
                               bool directory, bool protected_root = false) {
  check_handle(h, directory);
  FILE_ID_INFO id{};
  win(GetFileInformationByHandleEx(h, FileIdInfo, &id, static_cast<DWORD>(sizeof(id))),
      "compare opened descendant identity");
  need(id.VolumeSerialNumber == anchor.VolumeSerialNumber, "transaction object stays on admitted NTFS volume");
  if (!directory) {
    BY_HANDLE_FILE_INFORMATION info{};
    win(GetFileInformationByHandle(h, &info), "validate direct M70 file");
    need(info.nNumberOfLinks == 1, "M70 file has no extra links");
  }
  ScopedSecurity security(h);
  SECURITY_DESCRIPTOR_CONTROL flags{};
  DWORD revision = 0;
  need(security.owner && IsValidSid(security.owner) && EqualSid(security.owner, user) &&
       security.dacl && IsValidAcl(security.dacl) && security.dacl->AceCount == 2,
       "verify exact opened transaction owner and rule count");
  win(GetSecurityDescriptorControl(security.value, &flags, &revision), "read opened transaction protection");
  need(((flags & SE_DACL_PROTECTED) != 0) == protected_root, "verify exact transaction inheritance boundary");
  const DWORD required = (protected_root ? 0 : INHERITED_ACE) |
    (directory ? CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE : 0);
  bool user_seen = false, system_seen = false;
  for (DWORD i = 0; i < security.dacl->AceCount; ++i) {
    void* raw = nullptr;
    win(GetAce(security.dacl, i, &raw), "inspect held transaction ACL");
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    need(header && header->AceType == ACCESS_ALLOWED_ACE_TYPE && header->AceFlags == required &&
         header->AceSize >= sizeof(ACCESS_ALLOWED_ACE), "exact held allow ACE shape");
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    need(IsValidSid(sid) && ace->Mask == FILE_ALL_ACCESS, "exact held allow ACE rights");
    if (!user_seen && EqualSid(sid, user)) user_seen = true;
    else if (!system_seen && IsWellKnownSid(sid, WinLocalSystemSid)) system_seen = true;
    else throw Failure{"unexpected held transaction principal", 0};
  }
  need(user_seen && system_seen, "only current user and SYSTEM reach transaction objects");
  return id;
}

struct NativeRenameInfo {
  BOOLEAN replace_if_exists;
  HANDLE destination_directory;
  ULONG name_size;
  wchar_t name[64];
};
static_assert(offsetof(NativeRenameInfo, destination_directory) == 8 &&
              offsetof(NativeRenameInfo, name) == 20, "AMD64 native rename record");
using NativeSetInformation = NTSTATUS (NTAPI *)(HANDLE, PIO_STATUS_BLOCK, PVOID, ULONG, FILE_INFORMATION_CLASS);
struct PromotionResult { bool committed; DWORD code; };

constexpr auto final_receipt_leaf = L"stationary-ready.receipt";
constexpr auto retired_receipt_leaf = L"stationary-retired.receipt";
enum class ReceiptDestination { ready, retired };

static PromotionResult rename_receipt(HANDLE receipt, HANDLE parent, ReceiptDestination destination) {
  // Use the native relative rename contract directly. The initial Win32
  // SetFileInformationByHandle wrapper refused this root-relative shape on
  // the stock runner. There is no path fallback and no extended flags.
  const auto proc = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile");
  need(proc != nullptr, "native transaction set-information API");
  NativeSetInformation set_info = nullptr;
  static_assert(sizeof(set_info) == sizeof(proc));
  std::memcpy(&set_info, &proc, sizeof(set_info));
  const std::wstring name(destination == ReceiptDestination::ready ?
                          final_receipt_leaf : retired_receipt_leaf);
  need(single_leaf(name) && name.size() < 64, "fixed relative promotion destination");
  NativeRenameInfo info{};
  info.replace_if_exists = FALSE;
  info.destination_directory = parent;
  info.name_size = static_cast<ULONG>(name.size() * sizeof(wchar_t));
  std::memcpy(info.name, name.data(), info.name_size);
  IO_STATUS_BLOCK io{};
  const auto status = set_info(receipt, &io, &info, static_cast<ULONG>(sizeof(info)),
                               static_cast<FILE_INFORMATION_CLASS>(10));  // FileRenameInformation
  return {status >= 0, static_cast<DWORD>(status)};
}

[[maybe_unused]] static PromotionResult promote_receipt(HANDLE pending, HANDLE parent) {
  return rename_receipt(pending, parent, ReceiptDestination::ready);
}

[[maybe_unused]] static PromotionResult retire_receipt(HANDLE ready, HANDLE parent) {
  return rename_receipt(ready, parent, ReceiptDestination::retired);
}

}  // namespace chvm::m70_io
