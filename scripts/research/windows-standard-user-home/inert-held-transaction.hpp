#pragma once

// Proof-only fixed inert operations. There is no executable input, caller
// supplied path, browser receipt, or production helper command.
namespace inert_tx {
constexpr ULONG nt_regular = 0x40;
constexpr DWORD name_missing = 0xC0000034;
constexpr DWORD path_missing = 0xC000003A;
constexpr DWORD name_collision = 0xC0000035;
constexpr ACCESS_MASK directory_data = read_directory | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
constexpr ACCESS_MASK file_reader = FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL;
constexpr ACCESS_MASK file_writer = file_reader | FILE_WRITE_DATA | DELETE;
constexpr ACCESS_MASK stage_writer = directory_data | DELETE;
constexpr auto abandoned_name = L"abandoned-stage";
constexpr auto stage_name = L"complete-stage";
constexpr auto duplicate_name = L"duplicate-stage";
constexpr auto installed_name = L"installed-inert";
constexpr auto payload_leaf = L"payload.txt";
constexpr auto record_leaf = L"record.txt";
constexpr auto ordinary_leaf = L"ordinary-canary.txt";
constexpr std::string_view payload = "fixed inert payload";
constexpr std::string_view record = "fixture-record-v1";
constexpr std::string_view ordinary_bytes = "ordinary namespace unchanged";

struct OpenResult { HANDLE handle; NTSTATUS status; };

static OpenResult attempt(HANDLE root, const std::wstring& name, ULONG disposition,
                          ACCESS_MASK access, bool directory, DWORD sharing = hold_directory) {
  need(single_leaf(name), "fixed single synthetic transaction name");
  const auto bytes = static_cast<USHORT>(name.size() * sizeof(wchar_t));
  UNICODE_STRING leaf_name{bytes, bytes, const_cast<PWSTR>(name.c_str())};
  OBJECT_ATTRIBUTES attributes{};
  attributes.Length = static_cast<ULONG>(sizeof(attributes));
  attributes.RootDirectory = root;
  attributes.ObjectName = &leaf_name;
  attributes.Attributes = 0x00000040;  // OBJ_CASE_INSENSITIVE
  IO_STATUS_BLOCK io{};
  HANDLE handle = INVALID_HANDLE_VALUE;
  const auto native = nt_open_relative();
  const auto status = native(&handle, access | SYNCHRONIZE, &attributes, &io, nullptr,
    FILE_ATTRIBUTE_NORMAL, sharing, disposition,
    nt_synchronous_nonalert | nt_open_reparse | (directory ? nt_directory : nt_regular),
    nullptr, 0);
  return {handle, status};
}

static HANDLE opened(HANDLE root, const std::wstring& name, ULONG disposition,
                     ACCESS_MASK access, bool directory, DWORD sharing = hold_directory) {
  const auto out = attempt(root, name, disposition, access, directory, sharing);
  need(out.status >= 0 && out.handle && out.handle != INVALID_HANDLE_VALUE, "open synthetic leaf through held transaction directory",
       static_cast<DWORD>(out.status));
  return out.handle;
}

static void absent(HANDLE root, const std::wstring& name, bool directory) {
  const auto out = attempt(root, name, nt_open, directory ? read_directory : file_reader, directory, shared);
  Handle close_if_present(out.handle);
  const auto status = static_cast<DWORD>(out.status);
  need((out.handle == INVALID_HANDLE_VALUE || !out.handle) && (status == name_missing || status == path_missing),
       "synthetic transaction object is absent", status);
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
    win(GetFileInformationByHandle(h, &info), "validate direct synthetic file");
    need(info.nNumberOfLinks == 1, "synthetic file has no extra links");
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

static FILE_ID_INFO write_leaf(HANDLE parent, const wchar_t* name, std::string_view bytes,
                              PSID user, const FILE_ID_INFO& anchor) {
  Handle file(opened(parent, name, nt_create, file_writer, false));
  const auto before = admitted(file.value, user, anchor, false);
  DWORD length = 0;
  need(bytes.size() <= 64, "fixed small synthetic payload");
  win(WriteFile(file.value, bytes.data(), static_cast<DWORD>(bytes.size()), &length, nullptr),
      "write bytes through the admitted file handle");
  need(length == bytes.size(), "write exact synthetic payload");
  win(FlushFileBuffers(file.value), "flush synthetic payload before promotion");
  need(identical(before, admitted(file.value, user, anchor, false)), "write held the exact opened file");
  return before;
}

static void check_leaf(HANDLE parent, const wchar_t* name, std::string_view bytes,
                       PSID user, const FILE_ID_INFO& anchor, const FILE_ID_INFO& original,
                       bool remove_after = false) {
  {
    Handle file(opened(parent, name, nt_open, file_reader | (remove_after ? DELETE : 0), false));
    need(identical(original, admitted(file.value, user, anchor, false)),
         "lookup or removal reached the exact held transaction file");
    char contents[64]{};
    DWORD count = 0;
    win(ReadFile(file.value, contents, static_cast<DWORD>(sizeof(contents)), &count, nullptr),
        "read committed bytes by handle");
    need(std::string_view(contents, count) == bytes, "lookup verified exact inert bytes");
    if (remove_after) {
      FILE_DISPOSITION_INFO info{TRUE};
      win(SetFileInformationByHandle(file.value, FileDispositionInfo, &info, static_cast<DWORD>(sizeof(info))),
          "mark only the identity-checked synthetic file for removal");
    }
  }
  if (remove_after) absent(parent, name, false);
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

enum class CommitDestination { inert_directory, stationary_receipt };
constexpr auto final_receipt_leaf = L"stationary-ready.receipt";

static PromotionResult promote(HANDLE pending, HANDLE parent,
                               CommitDestination destination = CommitDestination::inert_directory) {
  // Use the native relative rename contract directly. The initial Win32
  // SetFileInformationByHandle wrapper refused this root-relative shape on
  // the stock runner. There is no path fallback and no extended flags.
  const auto proc = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile");
  need(proc != nullptr, "native transaction set-information API");
  NativeSetInformation set_info = nullptr;
  static_assert(sizeof(set_info) == sizeof(proc));
  std::memcpy(&set_info, &proc, sizeof(set_info));
  const std::wstring name(destination == CommitDestination::inert_directory
                              ? installed_name : final_receipt_leaf);
  need(single_leaf(name) && name.size() < 64, "fixed relative promotion destination");
  NativeRenameInfo info{};
  info.replace_if_exists = FALSE;
  info.destination_directory = parent;
  info.name_size = static_cast<ULONG>(name.size() * sizeof(wchar_t));
  std::memcpy(info.name, name.data(), info.name_size);
  IO_STATUS_BLOCK io{};
  const auto status = set_info(pending, &io, &info, static_cast<ULONG>(sizeof(info)),
                               static_cast<FILE_INFORMATION_CLASS>(10));  // FileRenameInformation
  return {status >= 0, static_cast<DWORD>(status)};
}

static void mark_directory_removed(HANDLE h) {
  FILE_DISPOSITION_INFO info{TRUE};
  win(SetFileInformationByHandle(h, FileDispositionInfo, &info, static_cast<DWORD>(sizeof(info))),
      "remove only the empty identity-checked synthetic directory");
}

static void run(HANDLE local_data, const wchar_t* ordinary_name, const wchar_t* preview_name,
                const FILE_ID_INFO& ordinary_id, const FILE_ID_INFO& preview_id, PSID user) {
  Handle ordinary(opened(local_data, ordinary_name, nt_open, directory_data, true));
  Handle preview(opened(local_data, preview_name, nt_open, directory_data, true));
  need(identical(ordinary_id, admitted(ordinary.value, user, ordinary_id, true, true)) &&
       identical(preview_id, admitted(preview.value, user, preview_id, true, true)) &&
       !identical(ordinary_id, preview_id), "transaction leaves stay bound to distinct admitted roots");
  const auto canary_id = write_leaf(ordinary.value, ordinary_leaf, ordinary_bytes, user, ordinary_id);

  // Stop before writing a record. Staging alone is not a committed install.
  {
    Handle partial(opened(preview.value, abandoned_name, nt_create, stage_writer, true));
    const auto partial_id = admitted(partial.value, user, preview_id, true);
    const auto partial_payload = write_leaf(partial.value, payload_leaf, payload, user, preview_id);
    absent(partial.value, record_leaf, false);
    absent(preview.value, installed_name, true);
    check_leaf(partial.value, payload_leaf, payload, user, preview_id, partial_payload, true);
    need(identical(partial_id, admitted(partial.value, user, preview_id, true)), "clean only the incomplete stage identity");
    mark_directory_removed(partial.value);
  }
  absent(preview.value, abandoned_name, true);

  FILE_ID_INFO committed_id{}, payload_id{}, record_id{};
  {
    Handle staging(opened(preview.value, stage_name, nt_create, stage_writer, true));
    committed_id = admitted(staging.value, user, preview_id, true);
    payload_id = write_leaf(staging.value, payload_leaf, payload, user, preview_id);
    record_id = write_leaf(staging.value, record_leaf, record, user, preview_id);
    const auto duplicate = attempt(staging.value, record_leaf, nt_create, file_writer, false);
    Handle reject_if_opened(duplicate.handle);
    need((duplicate.handle == INVALID_HANDLE_VALUE || !duplicate.handle) &&
         static_cast<DWORD>(duplicate.status) == name_collision,
         "exclusive staged record refuses a duplicate", static_cast<DWORD>(duplicate.status));
    absent(preview.value, installed_name, true);
    const auto promotion = promote(staging.value, preview.value);
    need(promotion.committed, "promote directory through the held preview parent", promotion.code);
    need(identical(committed_id, admitted(staging.value, user, preview_id, true)),
         "same directory object held after promotion");
    // Allow sharing with our already-open DELETE-capable handle, without
    // requesting DELETE here. The original lease still disallows it.
    Handle opened_commit(opened(preview.value, installed_name, nt_open, read_directory, true, shared));
    need(identical(committed_id, admitted(opened_commit.value, user, preview_id, true)),
         "committed name and held stage identify the same object");
    check_leaf(opened_commit.value, payload_leaf, payload, user, preview_id, payload_id);
    check_leaf(opened_commit.value, record_leaf, record, user, preview_id, record_id);
  }
  absent(preview.value, stage_name, true);

  {
    Handle competing(opened(preview.value, duplicate_name, nt_create, stage_writer, true));
    admitted(competing.value, user, preview_id, true);
    const auto replaced = promote(competing.value, preview.value);
    need(!replaced.committed && replaced.code == name_collision,
         "do not overwrite an existing inert commit", replaced.code);
    mark_directory_removed(competing.value);
  }
  absent(preview.value, duplicate_name, true);

  {
    Handle committed(opened(preview.value, installed_name, nt_open, stage_writer, true));
    need(identical(committed_id, admitted(committed.value, user, preview_id, true)),
         "remove only the original committed directory");
    check_leaf(committed.value, payload_leaf, payload, user, preview_id, payload_id, true);
    check_leaf(committed.value, record_leaf, record, user, preview_id, record_id, true);
    mark_directory_removed(committed.value);
  }
  absent(preview.value, installed_name, true);
  absent(ordinary.value, installed_name, true);
  check_leaf(ordinary.value, ordinary_leaf, ordinary_bytes, user, ordinary_id, canary_id, true);
  need(identical(ordinary_id, admitted(ordinary.value, user, ordinary_id, true, true)) &&
       identical(preview_id, admitted(preview.value, user, preview_id, true, true)),
       "both original sibling identities remain bound throughout cleanup");
}
}  // namespace inert_tx
