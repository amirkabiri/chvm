// Native research only. Uses exclusively generated, disposable synthetic files.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <shlobj.h>
#include <vector>
#include <utility>
#include <objbase.h>
#include <winternl.h>
#include <array>
#include <cstddef>
#include <cstring>
#include <cwchar>
#include <iostream>
#include <string>
#include <string_view>

struct Failure { const char* stage; DWORD code; };
static void require(bool result, const char* stage, DWORD code = 0) {
  if (!result) throw Failure{stage, code};
}
static void checked(BOOL result, const char* stage) {
  if (!result) throw Failure{stage, GetLastError()};
}

struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
  Handle(Handle&& other) noexcept : value(other.value) { other.value = INVALID_HANDLE_VALUE; }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};

static constexpr DWORD share_read_write = FILE_SHARE_READ | FILE_SHARE_WRITE;
static constexpr ULONG nt_open = 1, nt_create = 2;
static constexpr ULONG nt_sync_noalert = 0x20, nt_open_reparse = 0x00200000;
using OpenRelative = NTSTATUS (NTAPI *)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES,
  PIO_STATUS_BLOCK, PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);

static OpenRelative relative_api() {
  const auto p = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCreateFile");
  require(p != nullptr, "native relative open API");
  OpenRelative open = nullptr;
  static_assert(sizeof(open) == sizeof(p));
  memcpy(&open, &p, sizeof(open));
  return open;
}

static Handle relative(HANDLE parent, const wchar_t* leaf, ACCESS_MASK access,
                       ULONG shares, ULONG disposition, PSECURITY_DESCRIPTOR acl = nullptr, bool create_directory = false) {
  const size_t count = std::wcslen(leaf);
  require(count > 0 && count <= 200 && std::wcspbrk(leaf, L"/\\:") == nullptr &&
          std::wcscmp(leaf, L".") != 0 && std::wcscmp(leaf, L"..") != 0,
          "fixed single leaf name");
  const USHORT bytes = static_cast<USHORT>(count * sizeof(wchar_t));
  UNICODE_STRING name{bytes, bytes, const_cast<PWSTR>(leaf)};
  OBJECT_ATTRIBUTES attr{};
  attr.Length = static_cast<ULONG>(sizeof(attr));
  attr.RootDirectory = parent;
  attr.ObjectName = &name;
  attr.Attributes = 0x00000040;  // OBJ_CASE_INSENSITIVE
  attr.SecurityDescriptor = acl;
  IO_STATUS_BLOCK io{};
  Handle out;
  const auto status = relative_api()(&out.value, access | SYNCHRONIZE, &attr, &io, nullptr,
    FILE_ATTRIBUTE_NORMAL, shares, disposition, nt_sync_noalert | nt_open_reparse | (create_directory ? 0x1 : 0),
    nullptr, 0);
  require(status >= 0, "native single-leaf open", static_cast<DWORD>(status));
  return out;
}

static FILE_ID_INFO check_object(HANDLE h, bool directory, bool single_link = false) {
  FILE_ATTRIBUTE_TAG_INFO tag{};
  checked(GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tag,
    static_cast<DWORD>(sizeof(tag))), "query opened object tag");
  require((tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0, "reject reparse object");
  require(((tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory,
          "require expected opened object type");
  if (single_link) {
    BY_HANDLE_FILE_INFORMATION info{};
    checked(GetFileInformationByHandle(h, &info), "query record link count");
    require(info.nNumberOfLinks == 1, "reject multiply-linked record");
  }
  FILE_ID_INFO identity{};
  checked(GetFileInformationByHandleEx(h, FileIdInfo, &identity,
    static_cast<DWORD>(sizeof(identity))), "query opened object identity");
  return identity;
}

static bool same_volume(const FILE_ID_INFO& a, const FILE_ID_INFO& b) {
  return a.VolumeSerialNumber == b.VolumeSerialNumber;
}


struct OwnedLocal {
  HLOCAL value = nullptr;
  ~OwnedLocal() { if (value) LocalFree(value); }
};

struct Security {
  PSECURITY_DESCRIPTOR value = nullptr;
  PACL dacl = nullptr;
  PSID owner = nullptr;
  explicit Security(HANDLE h) {
    const DWORD status = GetSecurityInfo(h, SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, nullptr, &dacl, nullptr, &value);
    require(status == ERROR_SUCCESS, "read opened ancestor security", status);
  }
  Security(const Security&) = delete;
  Security& operator=(const Security&) = delete;
  ~Security() { if (value) LocalFree(value); }
};

static std::wstring token_sid(HANDLE token) {
  alignas(TOKEN_USER) std::array<BYTE, 8192> bytes{};
  DWORD n = 0;
  checked(GetTokenInformation(token, TokenUser, bytes.data(),
    static_cast<DWORD>(bytes.size()), &n), "bounded process owner token");
  const auto* user = reinterpret_cast<const TOKEN_USER*>(bytes.data());
  LPWSTR literal = nullptr;
  checked(ConvertSidToStringSidW(user->User.Sid, &literal), "encode owner SID");
  const std::wstring result(literal);
  LocalFree(literal);
  return result;
}

static bool trusted(PSID sid, PSID owner) {
  return EqualSid(sid, owner) || IsWellKnownSid(sid, WinLocalSystemSid) ||
    IsWellKnownSid(sid, WinBuiltinAdministratorsSid);
}

static const char* exact_windows_modules_installer(PSID owner) {
  if (!owner || !IsValidSid(owner)) return "no-valid-owner";
  std::array<wchar_t, MAX_COMPUTERNAME_LENGTH + 1> computer{};
  DWORD computer_length = static_cast<DWORD>(computer.size());
  checked(GetComputerNameW(computer.data(), &computer_length), "local machine name");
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
static const char* role(PSID sid) {
  if (IsWellKnownSid(sid, WinAuthenticatedUserSid)) return "authenticated-users";
  if (IsWellKnownSid(sid, WinBuiltinUsersSid)) return "builtin-users";
  if (IsWellKnownSid(sid, WinWorldSid)) return "everyone";
  return "outside-trust-set";
}

static bool adequate(HANDLE handle, PSID owner, bool final_parent, size_t depth) {
  Security security(handle);
  const bool owner_in_policy = depth == 0
    ? std::string_view(exact_windows_modules_installer(security.owner)) == "equal"
    : security.owner && IsValidSid(security.owner) && trusted(security.owner, owner);
  if (!owner_in_policy) {
    std::cout << "Owner refused at depth " << depth << ".\n";
    return false;
  }
  if (depth == 0) std::cout << "Exact Windows Modules Installer root identity matched.\n";
  if (!security.dacl || !IsValidAcl(security.dacl) || security.dacl->AceCount > 96) {
    std::cout << "Refused depth " << depth << ": invalid or unbounded DACL.\n";
    return false;
  }
  constexpr DWORD security_changes = WRITE_DAC | WRITE_OWNER | GENERIC_ALL | MAXIMUM_ALLOWED;
  constexpr DWORD replacement = DELETE | FILE_DELETE_CHILD;
  constexpr DWORD metadata = FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | GENERIC_WRITE;
  constexpr DWORD create_children = FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
  const DWORD risky = security_changes | replacement | metadata |
    (final_parent ? create_children : 0);
  bool accepted = true;
  for (DWORD i = 0; i < security.dacl->AceCount; ++i) {
    void* raw = nullptr;
    if (!GetAce(security.dacl, i, &raw) || !raw) {
      std::cout << "Refused depth " << depth << ": unreadable ACE.\n";
      return false;
    }
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceFlags & INHERIT_ONLY_ACE) continue;
    if ((header->AceType != ACCESS_ALLOWED_ACE_TYPE &&
         header->AceType != ACCESS_DENIED_ACE_TYPE) ||
        header->AceSize < sizeof(ACCESS_ALLOWED_ACE)) {
      std::cout << "Refused depth " << depth << ": unsupported effective ACE shape.\n";
      return false;
    }
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    if (!IsValidSid(sid)) return false;
    if (header->AceType == ACCESS_ALLOWED_ACE_TYPE && !trusted(sid, owner) &&
        (ace->Mask & risky)) {
      if (accepted) std::cout << "Refused depth " << depth << ": " << role(sid)
        << " allow category; security=" << ((ace->Mask & security_changes) != 0)
        << " replacement=" << ((ace->Mask & replacement) != 0)
        << " metadata=" << ((ace->Mask & metadata) != 0)
        << " creation=" << ((ace->Mask & create_children) != 0) << "\n";
      accepted = false;
    }
  }
  if (accepted) std::cout << "Read-only depth " << depth << ": admitted ACL shape.\n";
  return owner_in_policy && accepted;
}

static void check_private(HANDLE handle, PSID owner) {
  Security security(handle);
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  require(security.owner && IsValidSid(security.owner) && EqualSid(security.owner, owner) &&
    security.dacl && IsValidAcl(security.dacl) && security.dacl->AceCount == 2 &&
    GetSecurityDescriptorControl(security.value, &control, &revision) &&
    (control & SE_DACL_PROTECTED), "fresh child has protected owner DACL");
  bool found_owner = false, found_system = false;
  for (DWORD i = 0; i < security.dacl->AceCount; ++i) {
    void* raw = nullptr;
    require(GetAce(security.dacl, i, &raw) && raw, "read child ACE");
    const auto* h = static_cast<const ACE_HEADER*>(raw);
    require(h->AceType == ACCESS_ALLOWED_ACE_TYPE && h->AceFlags == 0 &&
            h->AceSize >= sizeof(ACCESS_ALLOWED_ACE), "plain protected child ACE");
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    require(IsValidSid(sid) && ace->Mask == FILE_ALL_ACCESS, "exact private ACE mask");
    if (!found_owner && EqualSid(sid, owner)) found_owner = true;
    else if (!found_system && IsWellKnownSid(sid, WinLocalSystemSid)) found_system = true;
    else throw Failure{"unexpected private ACE identity", 0};
  }
  require(found_owner && found_system, "only owner and SYSTEM accepted");
}

static std::wstring new_leaf() {
  std::array<UCHAR, 16> bytes{};
  require(BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()),
    BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0, "fixture-only random name");
  constexpr wchar_t hex[] = L"0123456789abcdef";
  std::wstring name = L"chvm-diag-";
  for (const auto b : bytes) {
    name += hex[b >> 4];
    name += hex[b & 15];
  }
  return name;
}

static std::wstring profile_local() {
  PWSTR value = nullptr;
  const HRESULT status = SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &value);
  if (FAILED(status) || !value) {
    CoTaskMemFree(value);
    throw Failure{"resolve stock LocalAppData", static_cast<DWORD>(status)};
  }
  const std::wstring result(value);
  CoTaskMemFree(value);
  require(result.size() >= 6 && result.size() <= 1000 && result[1] == L':' &&
    result[2] == L'\\' && result.find(L'/') == std::wstring::npos &&
    result.back() != L'\\', "absolute drive-qualified stock location");
  return result;
}

static std::vector<Handle> open_path(const std::wstring& path, PSID owner, bool& admitted) {
  const std::wstring root = path.substr(0, 3);
  require(GetDriveTypeW(root.c_str()) == DRIVE_FIXED, "fixed drive");
  const ACCESS_MASK read_directory = FILE_LIST_DIRECTORY | FILE_TRAVERSE |
    FILE_READ_ATTRIBUTES | READ_CONTROL;
  std::vector<Handle> held;
  held.reserve(20);
  held.emplace_back(CreateFileW(root.c_str(), read_directory, share_read_write,
    nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  require(held.back().value != INVALID_HANDLE_VALUE, "open system drive anchor", GetLastError());
  const auto anchor = check_object(held.back().value, true);
  DWORD flags = 0;
  wchar_t fs[16]{};
  checked(GetVolumeInformationByHandleW(held.back().value, nullptr, 0, nullptr, nullptr,
    &flags, fs, 16), "identify stock opened volume");
  require((flags & FILE_PERSISTENT_ACLS) && std::wstring_view(fs) == L"NTFS",
          "stock root uses persistent-ACL NTFS");
  admitted = adequate(held.back().value, owner, false, 0);
  size_t start = 3;
  while (start < path.size()) {
    const size_t split = path.find(L'\\', start);
    const bool final = split == std::wstring::npos;
    const auto leaf = path.substr(start, final ? path.size() - start : split - start);
    require(held.size() < 20 && !leaf.empty() && leaf.back() != L'.' && leaf.back() != L' ',
            "bounded ordinary ancestor");
    auto next = relative(held.back().value, leaf.c_str(),
      read_directory, share_read_write, nt_open);
    require(same_volume(anchor, check_object(next.value, true)), "reject cross-volume ancestor");
    if (!adequate(next.value, owner, final, held.size())) admitted = false;
    held.push_back(std::move(next));
    if (final) break;
    start = split + 1;
  }
  require(held.size() >= 2, "stock path is not the drive root");
  return held;
}

static void verify() {
  Handle token;
  checked(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "process token");
  const std::wstring owner_literal = token_sid(token.value);
  OwnedLocal owner;
  PSID owner_sid = nullptr;
  checked(ConvertStringSidToSidW(owner_literal.c_str(), &owner_sid), "decode exact token owner");
  owner.value = owner_sid;
  const auto location = profile_local();
  bool admitted = false;
  auto held = open_path(location, owner_sid, admitted);
  require(admitted, "read-only stock walk refused before writing");
  const auto final_leaf = location.substr(location.find_last_of(L'\\') + 1);
  auto parent = relative(held[held.size() - 2].value, final_leaf.c_str(),
    FILE_READ_ATTRIBUTES | FILE_TRAVERSE | FILE_ADD_SUBDIRECTORY, share_read_write, nt_open);
  const auto original = check_object(held.back().value, true);
  const auto reopened = check_object(parent.value, true);
  require(same_volume(original, reopened) &&
          memcmp(&original.FileId, &reopened.FileId, sizeof(original.FileId)) == 0,
          "final parent is the same held object");

  const auto rule = L"O:" + owner_literal + L"D:P(A;;FA;;;SY)(A;;FA;;;" + owner_literal + L")";
  OwnedLocal descriptor;
  PSECURITY_DESCRIPTOR sd = nullptr;
  checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(rule.c_str(),
    SDDL_REVISION_1, &sd, nullptr), "isolated child descriptor");
  descriptor.value = sd;
  const auto leaf = new_leaf();
  auto child = relative(parent.value, leaf.c_str(),
    FILE_READ_ATTRIBUTES | READ_CONTROL | DELETE, 0, nt_create, sd, true);
  // Only this new empty child can be removed: an existing name was never opened.
  struct Cleanup {
    Handle& child;
    ~Cleanup() {
      if (child.value == INVALID_HANDLE_VALUE) return;
      FILE_DISPOSITION_INFO remove{TRUE};
      SetFileInformationByHandle(child.value, FileDispositionInfo, &remove,
        static_cast<DWORD>(sizeof(remove)));
    }
  } cleanup{child};
  FILE_DISPOSITION_INFO removal{TRUE};
  require(same_volume(check_object(held.back().value, true), check_object(child.value, true)),
          "fresh child on held parent volume");
  check_private(child.value, owner_sid);
  checked(SetFileInformationByHandle(child.value, FileDispositionInfo, &removal,
      static_cast<DWORD>(sizeof(removal))), "delete only created empty child by handle");
  const HANDLE child_handle = child.value;
  child.value = INVALID_HANDLE_VALUE;
  checked(CloseHandle(child_handle), "close owned child and complete deletion");
  bool absent = false;
  try {
    static_cast<void>(relative(held.back().value, leaf.c_str(),
      FILE_READ_ATTRIBUTES, share_read_write, nt_open));
  } catch (const Failure& reason) {
    absent = std::string_view(reason.stage) == "native single-leaf open" &&
      reason.code == 0xC0000034U;  // STATUS_OBJECT_NAME_NOT_FOUND
  }
  require(absent, "confirm owned empty child was removed");
  std::cout << "Stock LocalAppData opened ancestry accepted ("
            << held.size() - 1 << " components); verified and removed a fresh protected empty child.\n";
}

int wmain() {
  try {
    verify();
    return 0;
  } catch (const Failure& failure) {
    std::cerr << "Stock admission probe refused: " << failure.stage << " (" << failure.code << ")\n";
    return 1;
  }
}
