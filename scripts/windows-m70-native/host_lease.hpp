#pragma once

// Unprivileged Windows x64 storage admission. No account/test harness,
// caller paths, policy changes, directory writes or launcher in this layer.
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <shlobj.h>
#include <userenv.h>
#include <winternl.h>
#include <algorithm>
#include <array>
#include <cstddef>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <vector>
#include <utility>

namespace chvm::m70_host {

struct Failure { const char* stage; DWORD code; };

static void need(bool result, const char* stage, DWORD code = 0) {
  if (!result) throw Failure{stage, code};
}
static void win(BOOL result, const char* stage) {
  if (!result) throw Failure{stage, GetLastError()};
}

struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};

static std::wstring user_sid(HANDLE token) {
  DWORD bytes = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &bytes);
  need(bytes > 0 && bytes <= 16384, "bounded token owner");
  std::vector<BYTE> buffer(bytes);
  win(GetTokenInformation(token, TokenUser, buffer.data(), bytes, &bytes), "token owner");
  const auto sid = reinterpret_cast<const TOKEN_USER*>(buffer.data())->User.Sid;
  LPWSTR string = nullptr;
  win(ConvertSidToStringSidW(sid, &string), "token SID encoding");
  const std::wstring result(string);
  LocalFree(string);
  return result;
}

static void require_standard(HANDLE token) {
  alignas(DWORD) BYTE administrators[SECURITY_MAX_SID_SIZE]{};
  DWORD bytes = static_cast<DWORD>(sizeof(administrators));
  win(CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr, administrators, &bytes),
      "define administrators group");
  BOOL member = TRUE;
  win(CheckTokenMembership(token, administrators, &member), "test standard token");
  need(member == FALSE, "token is not a standard identity");
}

static void check_handle(HANDLE h, bool directory) {
  FILE_ATTRIBUTE_TAG_INFO tag{};
  win(GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tag,
        static_cast<DWORD>(sizeof(tag))), "opened object attributes");
  need(((tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory &&
       (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0, "plain opened object");
  wchar_t fs[16]{};
  DWORD flags = 0;
  win(GetVolumeInformationByHandleW(h, nullptr, 0, nullptr, nullptr, &flags, fs, 16),
      "opened object volume");
  need((flags & FILE_PERSISTENT_ACLS) != 0 && std::wstring_view(fs) == L"NTFS",
       "opened object on persistent-ACL NTFS");
}

static std::vector<BYTE> token_info(HANDLE token, TOKEN_INFORMATION_CLASS kind) {
  DWORD length = 0;
  GetTokenInformation(token, kind, nullptr, 0, &length);
  need(length > 0 && length <= 16384, "bounded token metadata");
  std::vector<BYTE> bytes(length);
  win(GetTokenInformation(token, kind, bytes.data(), length, &length), "read token metadata");
  return bytes;
}

struct ScopedSecurity {
  PSECURITY_DESCRIPTOR value = nullptr;
  PACL dacl = nullptr;
  PSID owner = nullptr;
  explicit ScopedSecurity(HANDLE h) {
    const auto status = GetSecurityInfo(h, SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, nullptr, &dacl, nullptr, &value);
    need(status == ERROR_SUCCESS, "held ancestor security", status);
  }
  ~ScopedSecurity() { if (value) LocalFree(value); }
};


static bool trusted(PSID sid, PSID owner) {
  return EqualSid(sid, owner) || IsWellKnownSid(sid, WinLocalSystemSid) ||
    IsWellKnownSid(sid, WinBuiltinAdministratorsSid);
}

static const char* exact_windows_modules_installer(PSID owner) {
  if (!owner || !IsValidSid(owner)) return "no-valid-owner";
  std::array<wchar_t, MAX_COMPUTERNAME_LENGTH + 1> computer{};
  DWORD computer_length = static_cast<DWORD>(computer.size());
  win(GetComputerNameW(computer.data(), &computer_length), "local machine name");
  alignas(DWORD) std::array<BYTE, SECURITY_MAX_SID_SIZE> value{};
  std::array<wchar_t, 32> domain{};
  DWORD value_bytes = static_cast<DWORD>(value.size());
  DWORD domain_chars = static_cast<DWORD>(domain.size());
  SID_NAME_USE type{};
  constexpr wchar_t service[] = L"NT SERVICE\\TrustedInstaller";
  const BOOL found = LookupAccountNameW(computer.data(), service, value.data(),
    &value_bytes, domain.data(), &domain_chars, &type);
  if (!found || !IsValidSid(value.data()) ||
      CompareStringOrdinal(domain.data(), -1, L"NT SERVICE", -1, TRUE) != CSTR_EQUAL)
    return "local-lookup-unavailable";
  const SID_IDENTIFIER_AUTHORITY nt = SECURITY_NT_AUTHORITY;
  // S-1-5-80 is the service SID authority; only the exact resolved service
  // identity is compared, not an allowlist of all service SIDs.
  if (memcmp(GetSidIdentifierAuthority(value.data()), &nt, sizeof(nt)) != 0 ||
      *GetSidSubAuthorityCount(value.data()) < 1 ||
      *GetSidSubAuthority(value.data(), 0) != 80) return "not-service-authority";
  return EqualSid(owner, value.data()) ? "equal" : "different";
}
static bool adequate(HANDLE handle, PSID owner, bool final_parent, size_t depth) {
  ScopedSecurity security(handle);
  const bool admitted_owner = depth == 0
    ? std::string_view(exact_windows_modules_installer(security.owner)) == "equal"
    : security.owner && IsValidSid(security.owner) && trusted(security.owner, owner);
  if (!admitted_owner || !security.dacl || !IsValidAcl(security.dacl) ||
      security.dacl->AceCount > 96) return false;
  constexpr DWORD security_changes = WRITE_DAC | WRITE_OWNER | GENERIC_ALL | MAXIMUM_ALLOWED;
  constexpr DWORD replacement = DELETE | FILE_DELETE_CHILD;
  constexpr DWORD metadata = FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | GENERIC_WRITE;
  constexpr DWORD create_children = FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
  const DWORD risky = security_changes | replacement | metadata |
    (final_parent ? create_children : 0);
  for (DWORD i = 0; i < security.dacl->AceCount; ++i) {
    void* raw = nullptr;
    if (!GetAce(security.dacl, i, &raw)) return false;
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceFlags & INHERIT_ONLY_ACE) continue;
    if ((header->AceType != ACCESS_ALLOWED_ACE_TYPE &&
         header->AceType != ACCESS_DENIED_ACE_TYPE) ||
        header->AceSize < sizeof(ACCESS_ALLOWED_ACE)) return false;
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    if (!IsValidSid(sid) ||
        (header->AceType == ACCESS_ALLOWED_ACE_TYPE &&
         !trusted(sid, owner) && (ace->Mask & risky))) return false;
  }
  return true;
}

constexpr ACCESS_MASK read_directory = FILE_TRAVERSE | FILE_LIST_DIRECTORY | READ_CONTROL | FILE_READ_ATTRIBUTES;
constexpr DWORD hold_directory = FILE_SHARE_READ | FILE_SHARE_WRITE;
constexpr ULONG nt_open = 1, nt_create = 2;
constexpr ULONG nt_synchronous_nonalert = 0x20, nt_open_reparse = 0x00200000, nt_directory = 0x1;
using OpenRelative = NTSTATUS (NTAPI *)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES,
  PIO_STATUS_BLOCK, PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);

static OpenRelative nt_open_relative() {
  const auto p = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCreateFile");
  need(p != nullptr, "checked relative open API");
  OpenRelative fn = nullptr;
  static_assert(sizeof(fn) == sizeof(p));
  memcpy(&fn, &p, sizeof(fn));
  return fn;
}

static bool single_leaf(const std::wstring& token) {
  return !token.empty() && token.size() <= 180 && token != L"." && token != L".." &&
    token.back() != L'.' && token.back() != L' ' && token.find_first_of(L"\\/:\r\n") == std::wstring::npos;
}

static HANDLE open_relative(HANDLE parent, const std::wstring& leaf_name, ULONG disposition, PSECURITY_DESCRIPTOR acl = nullptr) {
  need(single_leaf(leaf_name), "bounded fixed relative leaf");
  const auto count = static_cast<USHORT>(leaf_name.size() * sizeof(wchar_t));
  UNICODE_STRING name{count, count, const_cast<PWSTR>(leaf_name.c_str())};
  OBJECT_ATTRIBUTES attr{};
  attr.Length = sizeof(attr);
  attr.RootDirectory = parent;
  attr.ObjectName = &name;
  attr.SecurityDescriptor = acl;
  attr.Attributes = 0x00000040;  // OBJ_CASE_INSENSITIVE
  IO_STATUS_BLOCK io{};
  HANDLE out = INVALID_HANDLE_VALUE;
  const auto status = nt_open_relative()(&out, read_directory | SYNCHRONIZE, &attr, &io, nullptr,
    FILE_ATTRIBUTE_NORMAL, hold_directory, disposition, nt_synchronous_nonalert | nt_open_reparse | nt_directory,
    nullptr, 0);
  need(status >= 0 && out != INVALID_HANDLE_VALUE, "open single leaf by held ancestor", static_cast<DWORD>(status));
  return out;
}

static FILE_ID_INFO identity(HANDLE handle) {
  check_handle(handle, true);
  FILE_ID_INFO val{};
  win(GetFileInformationByHandleEx(handle, FileIdInfo, &val, static_cast<DWORD>(sizeof(val))),
      "persistent directory object identity");
  return val;
}

static bool identical(const FILE_ID_INFO& a, const FILE_ID_INFO& b) {
  return a.VolumeSerialNumber == b.VolumeSerialNumber &&
    std::memcmp(a.FileId.Identifier, b.FileId.Identifier, sizeof(a.FileId.Identifier)) == 0;
}

static std::wstring registered_profile(HANDLE user) {
  DWORD bytes = 0;
  GetUserProfileDirectoryW(user, nullptr, &bytes);
  need(bytes >= 6 && bytes <= 200, "bounded actual Windows user profile");
  std::vector<wchar_t> value(bytes);
  win(GetUserProfileDirectoryW(user, value.data(), &bytes), "resolve the actual loaded Windows user profile");
  std::wstring path(value.data());
  need(path.size() >= 6 && path[1] == L':' && path[2] == L'\\' &&
       path.find(L':', 2) == std::wstring::npos &&
       path.find_first_of(L"/\r\n") == std::wstring::npos &&
       path.back() != L'\\', "absolute local Windows profile path");
  return path;
}

static std::wstring known_local_data() {
  // A null shell token intentionally means this verified process user. Refuse
  // any additional thread impersonation rather than resolve another user's folder.
  Handle effective;
  const BOOL impersonating = OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &effective.value);
  need(!impersonating && GetLastError() == ERROR_NO_TOKEN, "verified primary token is effective for Known Folder query");
  PWSTR path = nullptr;
  const HRESULT status = SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &path);
  if (FAILED(status) || !path) {
    CoTaskMemFree(path);
    throw Failure{"OS-resolved LocalAppData Known Folder is unavailable", static_cast<DWORD>(status)};
  }
  const std::wstring result(path);
  CoTaskMemFree(path);
  need(result.size() >= 6 && result.size() <= 220 && result[1] == L':' && result[2] == L'\\' &&
       result.find(L':', 2) == std::wstring::npos &&
       result.find_first_of(L"/\r\n") == std::wstring::npos && result.back() != L'\\',
       "LocalAppData must be a bounded absolute local Windows path");
  return result;
}

static std::vector<std::unique_ptr<Handle>> admit_profile_path(const std::wstring& path, PSID user) {
  std::vector<std::unique_ptr<Handle>> held;
  const auto drive = path.substr(0, 3);
  need(GetDriveTypeW(drive.c_str()) == DRIVE_FIXED, "profile is on a fixed local drive");
  auto root = std::make_unique<Handle>(CreateFileW(drive.c_str(), read_directory, hold_directory,
    nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(root->value != INVALID_HANDLE_VALUE, "hold Windows profile volume root", GetLastError());
  const auto anchor = identity(root->value);
  need(adequate(root->value, user, false, 0), "stock drive root ACL admitted");
  held.push_back(std::move(root));
  size_t start = 3;
  while (start < path.size()) {
    need(held.size() < 16, "bounded held ancestry");
    const auto split = path.find(L'\\', start);
    const bool last = split == std::wstring::npos;
    const auto part = path.substr(start, last ? path.size() - start : split - start);
    auto next = std::make_unique<Handle>(open_relative(held.back()->value, part, nt_open));
    need(identity(next->value).VolumeSerialNumber == anchor.VolumeSerialNumber,
         "every profile segment stays on the same volume");
    need(adequate(next->value, user, last, held.size()), "stock ancestor ACL admitted");
    held.push_back(std::move(next));
    if (last) break;
    start = split + 1;
  }
  need(held.size() >= 3, "profile is neither drive root nor direct drive child");
  ScopedSecurity home(held.back()->value);
  if (!home.owner || !IsValidSid(home.owner) || !EqualSid(home.owner, user)) {
    const DWORD category = !home.owner || !IsValidSid(home.owner) ? 1
      : IsWellKnownSid(home.owner, WinLocalSystemSid) ? 2
      : IsWellKnownSid(home.owner, WinBuiltinAdministratorsSid) ? 3 : 4;
    throw Failure{"LocalAppData boundary is exactly user-owned", category};
  }
  return held;
}

static void require_registered_path(const std::wstring& registered, const std::wstring& known) {
  need(known.size() > registered.size() && known[registered.size()] == L'\\' &&
       CompareStringOrdinal(registered.c_str(), static_cast<int>(registered.size()),
         known.c_str(), static_cast<int>(registered.size()), TRUE) == CSTR_EQUAL,
       "LocalAppData must belong to the registered standard-user profile");
}

static void verify_registered_parent(const std::wstring& registered,
                                     const std::vector<std::unique_ptr<Handle>>& held) {
  const size_t profile_depth = 1 + static_cast<size_t>(std::count(registered.begin() + 3, registered.end(), L'\\'));
  need(profile_depth < held.size() - 1, "registered profile is a strict held ancestor");
  Handle reference(CreateFileW(registered.c_str(), read_directory, hold_directory, nullptr, OPEN_EXISTING,
       FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(reference.value != INVALID_HANDLE_VALUE, "open exact registered-profile reference", GetLastError());
  need(identical(identity(reference.value), identity(held[profile_depth]->value)),
       "registered profile reference matches its held ancestor");
}


// Hold every ancestor, the verified user identity and the exact Known Folder
// capability until the bounded worker returns. The worker must still create
// or re-admit its own fixed private roots and every descendant by handle.
class HostLease final {
 public:
  static HostLease current_user() {
    Handle primary;
    win(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &primary.value),
        "read actual primary user token");
    const auto type = token_info(primary.value, TokenType);
    need(type.size() >= sizeof(TOKEN_TYPE) &&
         *reinterpret_cast<const TOKEN_TYPE*>(type.data()) == TokenPrimary,
         "storage admission uses the actual primary token");
    Handle membership;
    win(DuplicateToken(primary.value, SecurityImpersonation, &membership.value),
        "duplicate token only for membership query");
    require_standard(membership.value);
    const auto groups = token_info(primary.value, TokenGroups);
    constexpr auto offset = offsetof(TOKEN_GROUPS, Groups);
    need(groups.size() >= offset, "bounded token groups header");
    const auto* list = reinterpret_cast<const TOKEN_GROUPS*>(groups.data());
    need(list->GroupCount <= 256 &&
         list->GroupCount <= (groups.size() - offset) / sizeof(SID_AND_ATTRIBUTES),
         "bounded primary token groups");
    for (DWORD i = 0; i < list->GroupCount; ++i) {
      const auto sid = list->Groups[i].Sid;
      need(IsValidSid(sid) && !IsWellKnownSid(sid, WinBuiltinAdministratorsSid),
           "standard token has no Administrators group, including disabled groups");
    }
    const auto elevation = token_info(primary.value, TokenElevation);
    need(elevation.size() >= sizeof(TOKEN_ELEVATION) &&
         !reinterpret_cast<const TOKEN_ELEVATION*>(elevation.data())->TokenIsElevated,
         "storage admission refuses elevated tokens");
    auto metadata = token_info(primary.value, TokenUser);
    const auto expected = token_info(primary.value, TokenOwner);
    need(metadata.size() >= sizeof(TOKEN_USER) && expected.size() >= sizeof(TOKEN_OWNER),
         "bounded SID-bearing primary identity");
    const auto actual_sid = reinterpret_cast<const TOKEN_USER*>(metadata.data())->User.Sid;
    const auto default_sid = reinterpret_cast<const TOKEN_OWNER*>(expected.data())->Owner;
    need(IsValidSid(actual_sid) && IsValidSid(default_sid) && EqualSid(actual_sid, default_sid),
         "actual process user must be its default owner");
    const auto registered = registered_profile(primary.value);
    const auto folder = known_local_data();
    require_registered_path(registered, folder);
    auto held = admit_profile_path(folder, actual_sid);
    verify_registered_parent(registered, held);
    return HostLease(std::move(metadata), std::move(held));
  }

  HostLease(const HostLease&) = delete;
  HostLease& operator=(const HostLease&) = delete;
  HostLease(HostLease&&) = delete;
  HostLease& operator=(HostLease&&) = delete;

  HANDLE local_app_data() const { return ancestors_.back()->value; }
  FILE_ID_INFO local_app_data_id() const { return identity(local_app_data()); }
  PSID owner() const { return reinterpret_cast<const TOKEN_USER*>(identity_.data())->User.Sid; }

 private:
  HostLease(std::vector<BYTE>&& metadata, std::vector<std::unique_ptr<Handle>>&& held)
      : identity_(std::move(metadata)), ancestors_(std::move(held)) {}
  std::vector<BYTE> identity_;
  std::vector<std::unique_ptr<Handle>> ancestors_;
};

}  // namespace chvm::m70_host
