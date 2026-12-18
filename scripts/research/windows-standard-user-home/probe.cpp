// Disposable proof; only newly minted account and fixed synthetic leaves.
#include "probe-common.hpp"
#include <algorithm>
#include <bcrypt.h>
#include <utility>
#include "m70-staging-inventory.hpp"
#include <cstddef>
#include <cstring>
#include <shlobj.h>
#include <memory>
#include <userenv.h>
#include <winternl.h>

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

struct DisposablePassword {
  std::wstring value;
  void clear() {
    SecureZeroMemory(value.data(), value.size() * sizeof(wchar_t));
    value.clear();
  }
  ~DisposablePassword() { clear(); }
};

static std::wstring quote(const std::wstring& path) {
  need(!path.empty() && path.find_first_of(L"\"\r\n") == std::wstring::npos &&
       path.back() != L'\\', "single controlled process path");
  return L"\"" + path + L"\"";
}

static void check_primary_identity(HANDLE process, const std::wstring& expected) {
  Handle token;
  win(OpenProcessToken(process, TOKEN_QUERY | TOKEN_DUPLICATE, &token.value),
      "open actual primary process token");
  const auto token_type = token_info(token.value, TokenType);
  need(*reinterpret_cast<const TOKEN_TYPE*>(token_type.data()) == TokenPrimary, "actual primary token");
  // CheckTokenMembership requires an impersonation token; all other checks
  // must be made against the process's actual primary token.
  Handle membership;
  win(DuplicateToken(token.value, SecurityImpersonation, &membership.value),
      "duplicate read-only token for membership query");
  require_standard(membership.value);
  const auto groups = token_info(token.value, TokenGroups);
  const auto* list = reinterpret_cast<const TOKEN_GROUPS*>(groups.data());
  need(list->GroupCount <= 256, "bounded primary token groups");
  for (DWORD i = 0; i < list->GroupCount; ++i) {
    need(IsValidSid(list->Groups[i].Sid) &&
         !IsWellKnownSid(list->Groups[i].Sid, WinBuiltinAdministratorsSid),
         "primary token has no Administrators group even disabled");
  }
  const auto elevation = token_info(token.value, TokenElevation);
  need(!reinterpret_cast<const TOKEN_ELEVATION*>(elevation.data())->TokenIsElevated,
       "actual process token is not elevated");
  need(user_sid(token.value) == expected && std::string_view(token_owner_category(token.value)) == "current-user",
       "actual primary token user is the disposable user and its default owner matches");
}

static std::wstring own_user() {
  Handle token;
  win(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "own token");
  return user_sid(token.value);
}

static std::wstring executable_path() {
  wchar_t buffer[MAX_PATH]{};
  const DWORD length = GetModuleFileNameW(nullptr, buffer, MAX_PATH);
  need(length > 0 && length < MAX_PATH, "fixture executable path");
  return std::wstring(buffer, length);
}

static void copy_fixture(const wchar_t* source, const std::wstring& target) {
  // Copy bytes, not attributes or the source security descriptor.
  Handle from(CreateFileW(source, GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                          FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(from.value != INVALID_HANDLE_VALUE, "open fixed fixture input", GetLastError());
  check_handle(from.value, false);
  LARGE_INTEGER size{};
  win(GetFileSizeEx(from.value, &size), "size fixed fixture input");
  need(size.QuadPart > 0 && size.QuadPart <= 256LL * 1024 * 1024, "bounded fixture input");
  Handle to(CreateFileW(target.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                        FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(to.value != INVALID_HANDLE_VALUE, "create staged fixture bytes", GetLastError());
  std::array<BYTE, 64 * 1024> buffer{};
  LONGLONG done = 0;
  while (done < size.QuadPart) {
    DWORD read = 0, written = 0;
    const auto left = size.QuadPart - done;
    const auto step = static_cast<LONGLONG>(buffer.size());
    const auto count = static_cast<DWORD>(left < step ? left : step);
    win(ReadFile(from.value, buffer.data(), count, &read, nullptr), "read fixed fixture bytes");
    need(read > 0 && read <= count, "bounded fixture read");
    win(WriteFile(to.value, buffer.data(), read, &written, nullptr), "write staged fixture bytes");
    need(written == read, "write exact staged bytes");
    done += read;
  }
  win(FlushFileBuffers(to.value), "flush staged fixture bytes");
}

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
static const char* role(PSID sid) {
  if (IsWellKnownSid(sid, WinAuthenticatedUserSid)) return "authenticated-users";
  if (IsWellKnownSid(sid, WinBuiltinUsersSid)) return "builtin-users";
  if (IsWellKnownSid(sid, WinWorldSid)) return "everyone";
  return "outside-trust-set";
}

static bool adequate(HANDLE handle, PSID owner, bool final_parent, size_t depth) {
  ScopedSecurity security(handle);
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

static std::wstring upper_ascii(std::wstring text) {
  for (auto& ch : text) if (ch >= L'a' && ch <= L'z') ch = static_cast<wchar_t>(ch - L'a' + L'A');
  return text;
}

#include "inert-held-transaction.hpp"
#include "inert-transaction-restart.hpp"
#include "m70-held-write.hpp"
#include "stationary-held-receipt.hpp"
#include "../../windows-m70-native/worker.hpp"
#include "full-m70-held-fixture.hpp"
#include "m70-dummy-retirement.hpp"
#ifdef CHVM_M70_HELD_RETIREMENT_TEST
#include "m70-held-retirement-fixture.hpp"
#include "m70-held-disposition-fixture.hpp"
#include "m70-held-active-use-fixture.hpp"
#include "m70-inert-debug-detach-fixture.hpp"
#endif

static_assert(chvm::m70_helper::parse(L"install-m70") == chvm::m70_helper::Intent::install);
static_assert(chvm::m70_helper::parse(L"locate-m70") == chvm::m70_helper::Intent::locate);
static_assert(!chvm::m70_helper::parse(L"open"));
static_assert(!chvm::m70_helper::parse(L"install-m70 extra"));
static_assert(!chvm::m70_helper::parse(L"INSTALL-M70"));
static_assert([] {
  constexpr const wchar_t* args[]{L"fixture", L"install-m70", L"C:\\extra"};
  return !chvm::m70_helper::parse_process_args(3, args) &&
         chvm::m70_helper::parse_process_args(2, args) == chvm::m70_helper::Intent::install &&
         !chvm::m70_helper::parse_process_args(0, nullptr);
}());

static int check_siblings() {
  int custody_outcome = 0;
  Handle token;
  win(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "open standard profile token");
  const auto owner = user_sid(token.value);
  check_primary_identity(GetCurrentProcess(), owner);
  const auto meta = token_info(token.value, TokenUser);
  auto* user = reinterpret_cast<const TOKEN_USER*>(meta.data())->User.Sid;
  const auto registered = registered_profile(token.value);
  const auto profile = known_local_data();
  require_registered_path(registered, profile);
  auto held = admit_profile_path(profile, user);
  verify_registered_parent(registered, held);
  const auto home = held.back()->value;
  const auto home_id = identity(home);
  std::cout << "OS-resolved LocalAppData and its held same-NTFS ancestry admitted; final boundary is user-owned.\n";

  const auto nonce = random_hex();
  const auto unique = L"chvm-profile-fixture-" + nonce;
  const auto ordinary_name = unique + L"-ordinary", preview_name = unique + L"-preview";
  const auto control_name = unique + L"-control", moved_name = unique + L"-moved";
  const auto ordinary_path = profile + L"\\" + ordinary_name, preview_path = profile + L"\\" + preview_name;
  const auto control_path = profile + L"\\" + control_name, moved_path = profile + L"\\" + moved_name;
  Descriptor policy(L"O:" + owner + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + owner + L")");
  bool ordinary_created = false, preview_created = false, control_created = false, moved_created = false;
  try {
    {
      Handle ordinary(open_relative(home, ordinary_name, nt_create, policy.value));
      ordinary_created = true;
      Handle preview(open_relative(home, preview_name, nt_create, policy.value));
      preview_created = true;
      exact_object(ordinary_path, owner, true, true);
      exact_object(preview_path, owner, true, true);
      const auto ordinary_id = identity(ordinary.value), preview_id = identity(preview.value);
      need(ordinary_id.VolumeSerialNumber == home_id.VolumeSerialNumber &&
           preview_id.VolumeSerialNumber == home_id.VolumeSerialNumber &&
           !identical(ordinary_id, preview_id), "stable distinct sibling identities");
      Handle alias(open_relative(home, upper_ascii(ordinary_name), nt_open));
      need(identical(identity(alias.value), ordinary_id) &&
           !identical(identity(alias.value), preview_id), "case alias is still the ordinary identity");
      need(!single_leaf(preview_name + L"\\nested"), "nested candidate not a direct sibling");

      {
        Handle control(open_relative(home, control_name, nt_create, policy.value));
        control_created = true;
      }
      win(MoveFileExW(control_path.c_str(), moved_path.c_str(), 0), "unheld positive rename control");
      control_created = false;
      moved_created = true;
      const BOOL renamed = MoveFileExW(preview_path.c_str(), control_path.c_str(), 0);
      const DWORD denied = renamed ? ERROR_SUCCESS : GetLastError();
      if (renamed) {
        preview_created = false;
        control_created = true;
      }
      need(!renamed && (denied == ERROR_ACCESS_DENIED || denied == ERROR_SHARING_VIOLATION),
           "held preview root cannot be renamed by the test owner", denied);
      Handle verified(open_relative(home, preview_name, nt_open));
      need(identical(identity(verified.value), preview_id),
           "preview identity stays unchanged while the lease is held");
      inert_tx::run(home, ordinary_name.c_str(), preview_name.c_str(), ordinary_id, preview_id, user);
      {
        Handle writable(inert_tx::opened(home, preview_name, nt_open, inert_tx::directory_data, true));
        m70_held_write::check_inert(writable.value, preview_id, user);
        custody_outcome = m70_held_write::check_retained_custody(writable.value, preview_id, user);
        stationary_receipt::check(writable.value, preview_id, user);
      }
      inert_restart::run(nonce, owner, user, ordinary.value, preview.value, ordinary_id, preview_id);
    }
    win(RemoveDirectoryW(ordinary_path.c_str()), "remove ordinary synthetic child");
    ordinary_created = false;
    win(RemoveDirectoryW(preview_path.c_str()), "remove preview synthetic child");
    preview_created = false;
    win(RemoveDirectoryW(moved_path.c_str()), "remove rename control");
    moved_created = false;
  } catch (...) {
    if (ordinary_created) RemoveDirectoryW(ordinary_path.c_str());
    if (preview_created) RemoveDirectoryW(preview_path.c_str());
    if (control_created) RemoveDirectoryW(control_path.c_str());
    if (moved_created) RemoveDirectoryW(moved_path.c_str());
    throw;
  }
  std::cout << "User-owned sibling identities stayed distinct; case alias matched only ordinary; held preview rename refused and unheld control succeeded.\n";
  return custody_outcome;
}

static int child_failure(const Failure& e) {
  const std::string_view stage(e.stage);
  DWORD category = 34;
  if (stage == "bounded actual Windows user profile") category = 20;
  else if (stage == "resolve the actual loaded Windows user profile") category = 21;
  else if (stage == "absolute local Windows profile path") category = 22;
  else if (stage == "profile is on a fixed local drive") category = 23;
  else if (stage == "hold Windows profile volume root") category = 24;
  else if (stage == "profile is neither drive root nor direct drive child") category = 25;
  else if (stage == "LocalAppData boundary is exactly user-owned") category = 26;
  else if (stage == "stock ancestor ACL admitted") category = 27;
  else if (stage == "stock drive root ACL admitted") category = 28;
  else if (stage == "open single leaf by held ancestor") category = 29;
  else if (stage == "opened object attributes" || stage == "plain opened object" ||
           stage == "opened object volume" || stage == "opened object on persistent-ACL NTFS" ||
           stage == "every profile segment stays on the same volume") category = 30;
  else if (stage == "unheld positive rename control") category = 31;
  else if (stage == "held preview root cannot be renamed by the test owner") category = 32;
  else if (stage == "promote directory through the held preview parent") category = 38;
  else if (stage == "do not overwrite an existing inert commit") category = 39;
  else if (stage.find("transaction") != std::string_view::npos || stage.find("synthetic file") != std::string_view::npos)
    category = 40;
  else if (stage == "inert restart writer failed") category = 41;
  else if (stage == "fresh inert restart reader failed") category = 42;
  else if (stage.find("identity") != std::string_view::npos) category = 33;
  else if (stage == "verified primary token is effective for Known Folder query" ||
           stage == "OS-resolved LocalAppData Known Folder is unavailable") category = 35;
  else if (stage == "LocalAppData must be a bounded absolute local Windows path" ||
           stage == "LocalAppData must belong to the registered standard-user profile") category = 36;
  else if (stage == "registered profile is a strict held ancestor" ||
           stage == "open exact registered-profile reference" ||
           stage == "registered profile reference matches its held ancestor") category = 37;
  return static_cast<int>(0x3C000000 | (category << 16) | (e.code & 0xffff));
}

// Only the dummy fixture gets this reversible exit transport. Win32 and
// 0xC000xxxx NTSTATUS retain the full native code plus a small operation enum.
// Other complete codes pass through unmodified; never print paths or IDs.
constexpr DWORD retirement_fault_tag = 0xD7400000u;
constexpr DWORD retirement_fault_mask = 0xFFF00000u;
constexpr DWORD retirement_nt_family = 0x00080000u;

static DWORD retirement_error(const chvm::m70_host::Failure& e) {
  const std::string_view stage(e.stage);
  const DWORD operation =
      stage == "same-object no-replace dummy tombstone rename" ? 1u :
      stage == "dummy fixture existence check must resolve or explicitly report missing" ? 2u :
      stage == "open fixed leaf through held transaction directory" ? 3u :
      stage == "M70 transaction object is absent" ? 4u :
      stage == "delete exactly one held dummy object" ? 5u : 0u;
  const DWORD high = e.code & 0xFFFF0000u;
  if (high != 0u && high != 0xC0000000u) return e.code;
  return retirement_fault_tag | (operation << 16) |
      (high == 0u ? 0u : retirement_nt_family) | (e.code & 0xFFFFu);
}

static void log_retirement_error(retirement_fixture::Phase phase, DWORD status) {
  const bool tagged = (status & retirement_fault_mask) == retirement_fault_tag;
  const DWORD operation = tagged ? ((status >> 16) & 7u) : 0u;
  const DWORD code = !tagged ? status : (status & 0xFFFFu) |
      ((status & retirement_nt_family) ? 0xC0000000u : 0u);
  std::cerr << "M70_DUMMY_FAILURE phase=" << static_cast<unsigned int>(phase)
            << " operation=" << operation << " status=0x" << std::hex << status
            << " native=0x" << code << std::dec << '\n';
}

int wmain(int argc, wchar_t** argv) {
#ifdef CHVM_M70_HELD_RETIREMENT_TEST
  try {
    if (argc == 2 && std::wstring_view(argv[1]) == inert_debug_detach_fixture::child_role) {
      inert_debug_detach_fixture::child();
      return 0;
    }
    if (argc == 2 && std::wstring_view(argv[1]) == inert_debug_detach_fixture::controller_role) {
      inert_debug_detach_fixture::controller();
      return 0;
    }
    if (held_active_fixture::run(argc, argv)) return 0;
  } catch (const chvm::m70_synthetic_host::Failure& e) {
    std::cerr << "M70_INERT_ROLE_FAILURE stage=" << e.stage
              << " status=0x" << std::hex << e.code << std::dec << '\n';
    return child_failure(Failure{e.stage, e.code});
  } catch (const Failure& e) {
    return child_failure(e);
  }
  if (argc == 2) {
    const auto disposition = held_disposition_fixture::parse(argv[1]);
    if (disposition != held_disposition_fixture::Phase::none) {
      try {
        held_disposition_fixture::run(disposition);
        return 0;
      } catch (const chvm::m70_synthetic_host::Failure& e) {
        std::cerr << "M70_HELD_DISPOSITION_FAILURE phase=" << static_cast<unsigned>(disposition)
                  << " stage=" << e.stage << " native=0x" << std::hex << e.code << std::dec << '\n';
        return child_failure(Failure{e.stage, e.code});
      }
    }
    const auto phase = held_retirement_fixture::parse(argv[1]);
    if (phase != held_retirement_fixture::Phase::none) {
      try {
        held_retirement_fixture::run(phase);
        return 0;
      } catch (const chvm::m70_synthetic_host::Failure& e) {
        // Fixed source diagnostic, never variable account or path contents.
        std::cerr << "M70_HELD_RETIREMENT_FAILURE phase=" << static_cast<unsigned>(phase)
                  << " stage=" << e.stage << " native=0x" << std::hex << e.code << std::dec << '\n';
        return child_failure(Failure{e.stage, e.code});
      }
    }
  }
  if (argc != 1) return 64;  // No product or older research modes in this PE.
#endif
  if (argc == 2) {
    using retirement_fixture::Phase;
    const auto phase = retirement_fixture::parse(argv[1]);
    if (phase != Phase::none) {
      try {
        retirement_fixture::run(phase);
        return phase == Phase::cold_refusal ? 73 : 0;
      } catch (const chvm::m70_host::Failure& e) {
        if (phase == Phase::cold_refusal &&
            std::string_view(e.stage) == "dummy recovery requires complete held payload") return 0;
        return static_cast<int>(retirement_error(e));
      } catch (...) {
        return 74;
      }
    }
  }
  if (argc == 2 && (std::wstring_view(argv[1]) == full_m70_fixture::transport_mode ||
                    std::wstring_view(argv[1]) == full_m70_fixture::interruption_mode)) {
    try {
      return full_m70_fixture::run_standalone_writer(std::wstring_view(argv[1]) == full_m70_fixture::interruption_mode);
    } catch (const chvm::m70_host::Failure& e) {
      return child_failure(Failure{e.stage, e.code});
    } catch (const Failure& e) {
      return child_failure(e);
    }
  }
  if (argc >= 2 && (std::wstring_view(argv[1]) == inert_restart::write_phase ||
                   std::wstring_view(argv[1]) == inert_restart::recover_phase)) {
    try {
      const bool writer = std::wstring_view(argv[1]) == inert_restart::write_phase;
      const size_t count = writer ? 2 : inert_restart::EvidenceCount;
      need(static_cast<size_t>(argc) == count + 3, "fixed restart worker invocation");
      inert_restart::Evidence known{};
      for (size_t i = 0; i < count; ++i) known[i] = inert_restart::decode(argv[i + 3]);
      inert_restart::worker(writer, argv[2], known);
      return 0;
    } catch (const Failure& e) {
      return child_failure(e);
    }
  }
  if (argc == 2 && std::wstring_view(argv[1]) == L"--inspect-profile") {
    try {
      return check_siblings();
    } catch (const Failure& e) {
      return child_failure(e);
    }
  }
  Account account;
  DisposablePassword password;
  DWORD cleanup_logon = ERROR_SUCCESS;
  std::wstring base, stage, standalone, removal_fixture, sid;
  bool made_base = false, profile_attempted = false;
  int result = 0;
  try {
    need(argc == 1, "fixed fixture mode");
    account.create(cleanup_logon, &password.value);
    require_standard_identity(account.token.value);
    sid = user_sid(account.token.value);
    const auto runner = own_user();
    need(sid != runner, "distinct newly minted test user");
    wchar_t temp[MAX_PATH]{};
    const DWORD count = GetTempPathW(MAX_PATH, temp);
    need(count >= 3 && count < MAX_PATH && temp[1] == L':' && temp[2] == L'\\',
         "local harness temporary directory");
    base = std::wstring(temp) + L"chvm-home-proof-" + random_hex();
    stage = base + L"\\harness.exe";
    Descriptor bootstrap(L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + runner +
                         L")(A;OICI;GRGX;;;" + sid + L")");
    win(CreateDirectoryW(base.c_str(), &bootstrap.attrs), "fresh synthetic harness directory");
    made_base = true;
    copy_fixture(executable_path().c_str(), stage);
    wchar_t retirement_enabled[2]{};
#ifdef CHVM_M70_HELD_RETIREMENT_TEST
    if (argc == 1) {
      profile_attempted = true;
      auto verified_phases = [&](const auto& roles) {
        std::array<DWORD, 5> pids{};
        for (std::size_t i = 0; i < roles.size(); ++i) {
          try {
            pids[i] = full_m70_fixture::run_worker(roles[i], account, password, base, stage, sid);
          } catch (const Failure& e) {
            std::cerr << "M70_HELD_RETIREMENT_CHILD phase=" << (i + 1)
                      << " status=0x" << std::hex << e.code << std::dec << '\n';
            throw;
          }
          const auto previous = pids.begin() + static_cast<std::ptrdiff_t>(i);
          need(std::find(pids.begin(), previous, pids[i]) == previous,
               "separate verified standard-user child processes");
        }
      };
      wchar_t selected[16]{};
      wchar_t active[16]{};
      const auto active_mode = GetEnvironmentVariableW(L"CHVM_TEST_M70_ACTIVE_USE", active, 16);
      need(active_mode < 16, "fixed synthetic active-use mode");
      const auto mode = GetEnvironmentVariableW(L"CHVM_TEST_M70_HELD_DISPOSITION", selected, 16);
      need(mode < 16, "fixed held disposition fixture mode");
      wchar_t detach[2]{};
      const auto detach_mode = GetEnvironmentVariableW(L"CHVM_TEST_M70_INERT_DETACH", detach, 2);
      if (detach_mode != 0) {
        need(detach_mode == 1 && detach[0] == L'1' && mode == 0 && active_mode == 0,
             "fixed inert detach mode only");
        verified_phases(std::array{inert_debug_detach_fixture::controller_role});
        std::cout << "M70_INERT_DEBUG_DETACH: initial event file ID matched held self; "
                     "detached while explicitly suspended; one marker only after explicit release.\n";
      } else if (active_mode != 0) {
        const bool abrupt = std::wstring_view(active) == L"abrupt";
        need(mode == 0 && (abrupt || std::wstring_view(active) == L"normal"), "fixed active-only mode");
        const std::array roles{L"--m70-held-test-prepare",
            abrupt ? L"--m70-active-controller-abrupt" : L"--m70-active-controller-normal"};
        verified_phases(roles);
        if (abrupt)
          std::cout << "M70_ACTIVE_USE_AMBIGUOUS: child responded after supervisor death, "
                       "cold native lease acquired but armed-without-completion refused.\n";
        else
          std::cout << "M70_ACTIVE_USE_NORMAL: exact native lease refused cold contenders before "
                       "and after attributable child exit; matching completion permitted cold admission.\n";
      } else if (mode == 0) {
        constexpr std::array roles{L"--m70-held-test-prepare", L"--m70-held-test-controls",
            L"--m70-held-test-retire", L"--m70-held-test-cold", L"--m70-held-test-disputed"};
        verified_phases(roles);
        std::cout << "M70_HELD_RETIREMENT: 74 inert held files; same-ID no-replace retirement; "
                     "busy receipt and occupied lease refused unchanged; cold retired and disputed state "
                     "refused lookup/install without mutation. No real archive, deletion or browser launch.\n";
      } else if (std::wstring_view(selected) == L"complete") {
        constexpr std::array roles{L"--m70-held-test-prepare", L"--m70-held-test-retire",
            L"--m70-held-test-cold", L"--m70-held-test-erase", L"--m70-held-test-empty"};
        verified_phases(roles);
        std::cout << "M70_HELD_DISPOSITION: 74 same held dummy files and three empty children removed "
                     "before payload and tombstone; independent reader sees empty synthetic wrapper.\n";
      } else {
        need(std::wstring_view(selected) == L"interrupted", "fixed interrupted fixture mode");
        constexpr std::array roles{L"--m70-held-test-prepare", L"--m70-held-test-retire",
            L"--m70-held-test-cold", L"--m70-held-test-interrupt", L"--m70-held-test-cold-partial"};
        verified_phases(roles);
        std::cout << "M70_HELD_PARTIAL: worker stopped after one held dummy file; cold retry, preflight, "
                     "lookup and install refused; tombstone and 73 surviving identities/hashes unchanged.\n";
      }
      password.clear();
    } else
#endif
    if (GetEnvironmentVariableW(L"CHVM_TEST_M70_DUMMY_RETIREMENT", retirement_enabled, 2) == 1 &&
        retirement_enabled[0] == L'1') {
      profile_attempted = true;
      auto run = [&](const wchar_t* role) {
        try {
          return full_m70_fixture::run_worker(role, account, password, base, stage, sid);
        } catch (const Failure& e) {
          if (std::string_view(e.stage) == "standalone lookup/status mismatch")
            log_retirement_error(retirement_fixture::parse(role), e.code);
          throw;
        }
      };
      const auto prep = run(L"--m70-dummy-retirement-prepare");
      const auto stop = run(L"--m70-dummy-retirement-stop");
      const auto resume = run(L"--m70-dummy-retirement-resume");
      const auto partial = run(L"--m70-dummy-retirement-partial");
      const auto refuse = run(L"--m70-dummy-retirement-refusal");
      const auto inspect = run(L"--m70-dummy-retirement-inspect");
      password.clear();
      need(prep != stop && stop != resume && partial != refuse && refuse != inspect,
           "dummy retirement, interruption and recovery cross native process boundaries");
      std::cout << "M70_DUMMY_RETIREMENT: ready receipt retired before deletion; independent intact recovery removed only the dummy tree; partial recovery refused unchanged; sibling control intact. No browser archive or product data used.\n";
    } else if (full_m70_fixture::full_enabled()) {
      full_m70_fixture::stage_readonly_spool(temp, base);
      auto source = executable_path();
      source = source.substr(0, source.find_last_of(L'\\')) + L"\\" + std::wstring(full_m70_fixture::standalone_leaf);
      standalone = base + L"\\" + std::wstring(full_m70_fixture::standalone_leaf);
      copy_fixture(source.c_str(), standalone);
      const auto removal_leaf = L"chvm-m70-removal-fixture.exe";
      source = source.substr(0, source.find_last_of(L'\\')) + L"\\" + removal_leaf;
      removal_fixture = base + L"\\" + removal_leaf;
      copy_fixture(source.c_str(), removal_fixture);
      profile_attempted = true;
      // Recheck the actual standalone binary without any spool or directories.
      full_m70_fixture::run_worker(L"open", account, password, base, standalone, sid, 64);
      full_m70_fixture::run_worker(L"verify-m70-removal-preflight", account, password, base, standalone, sid, 64);
      full_m70_fixture::run_worker(full_m70_fixture::cold_mode, account, password, base, standalone, sid, 65);
      full_m70_fixture::run_worker(full_m70_fixture::interruption_mode, account, password, base, stage, sid);
      full_m70_fixture::run_worker(full_m70_fixture::cold_mode, account, password, base, standalone, sid, 65);
      full_m70_fixture::run_worker(L"verify-m70-no-receipt", account, password, base, removal_fixture, sid);
      const DWORD writer = full_m70_fixture::run_worker(full_m70_fixture::transport_mode,
                                                          account, password, base, stage, sid);
      const DWORD reader = full_m70_fixture::run_worker(full_m70_fixture::cold_mode,
                                                          account, password, base, standalone, sid);
      const DWORD preflight = full_m70_fixture::run_worker(L"verify-m70-removal-preflight",
                                                          account, password, base, removal_fixture, sid);
      const DWORD busy = full_m70_fixture::run_worker(L"verify-m70-busy-receipt",
                                                      account, password, base, removal_fixture, sid);
      const DWORD final_reader = full_m70_fixture::run_worker(full_m70_fixture::cold_mode,
                                                               account, password, base, standalone, sid);
      password.clear();
      need(reader != writer && preflight != writer && busy != preflight && final_reader != busy,
           "M70 writer, removal-access checks and cold readback cross real process boundaries");
      std::cout << "M70_REMOVAL_PREFLIGHT: incomplete state refused; healthy exact tree admitted; busy receipt refused; healthy retry and independent cold rehash passed. No deletion or browser launch.\n";
      std::cout << "M70_RESTART: a short exact prefix left only an incomplete attempt; cold locate refused. Independent retry committed all 74 exact files in a fresh slot, preserving the prior file bytes and identities; separate standalone PE cold-rehashed. No browser launch.\n";
    } else {
      STARTUPINFOW startup{};
      startup.cb = sizeof(startup);
      PROCESS_INFORMATION child{};
      auto command = quote(stage) + L" --inspect-profile";
      profile_attempted = true;
      const BOOL launched = CreateProcessWithLogonW(account.name.c_str(), L".", password.value.c_str(),
        LOGON_WITH_PROFILE, stage.c_str(), command.data(), CREATE_SUSPENDED,
        nullptr, base.c_str(), &startup, &child);
      const DWORD error = launched ? ERROR_SUCCESS : GetLastError();
      password.clear();
      need(launched, "start exact standard process with its own new Windows profile", error);
      Handle process(child.hProcess), thread(child.hThread);
      try {
        check_primary_identity(process.value, sid);
        std::cout << "Verified primary token belongs to the disposable non-elevated standard user.\n";
        need(ResumeThread(thread.value) == 1, "start verified fixture", GetLastError());
        need(WaitForSingleObject(process.value, 45000) == WAIT_OBJECT_0, "profile fixture deadline");
        DWORD code = 1;
        win(GetExitCodeProcess(process.value, &code), "read profile proof outcome");
        if ((code & 0xff000000) == 0x3C000000) {
          std::cerr << "Profile fixture stage/code: " << ((code >> 16) & 0xff)
                    << "/" << (code & 0xffff) << "\n";
        }
        need(code == 0 || code == m70_held_write::commit_access_refused ||
             code == m70_held_write::commit_share_refused, "standard-user profile proof failed", code);
        if (code == 0)
          std::cout << "M70_RETAINED_CUSTODY: no-replace promotion preserved held stage, child and measured member.\n";
        else
          std::cout << "M70_RETAINED_CUSTODY_BLOCKED: native status "
                    << (code == m70_held_write::commit_access_refused ? "C0000022" : "C0000043")
                    << "; held objects unchanged; no retry.\n";
        std::cout << "M70_STATIONARY_RECEIPT: held payload; pending hidden; identity-bound no-replace receipt visible; incomplete sibling unchanged.\n";
        std::cout << "M70_STAGED_WRITER_PROOF: same-handle digest, unknown-member refusal, and sticky short-input refusal passed.\n";
        std::cout << "Held Windows inert write, relative commit, exact lookup, duplicate refusal and cleanup passed inside the unchanged sibling leases.\n";
        std::cout << "Fresh verified standard-user process found only the complete inert commit after its writer exited; control and record bytes survived, bounded cleanup passed.\n";
      } catch (...) {
        if (WaitForSingleObject(process.value, 0) != WAIT_OBJECT_0) {
          TerminateProcess(process.value, 92);
          WaitForSingleObject(process.value, 5000);
        }
        throw;
      }
    }
  } catch (const Failure& e) {
    std::cerr << e.stage << " (" << e.code << ")\n";
    result = 1;
  }
  if (made_base) {
    if (!DeleteFileW((base + L"\\" + full_m70_fixture::spool_leaf).c_str()) &&
        GetLastError() != ERROR_FILE_NOT_FOUND) result = 1;
    if (!standalone.empty() && !DeleteFileW(standalone.c_str()) &&
        GetLastError() != ERROR_FILE_NOT_FOUND) result = 1;
    if (!removal_fixture.empty() && !DeleteFileW(removal_fixture.c_str()) &&
        GetLastError() != ERROR_FILE_NOT_FOUND) result = 1;
    if (!DeleteFileW(stage.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND) result = 1;
    if (!RemoveDirectoryW(base.c_str())) result = 1;
  }
  if (profile_attempted) {
    bool removed = false;
    for (int attempt = 0; attempt < 10; ++attempt) {
      if (DeleteProfileW(sid.c_str(), nullptr, nullptr) || GetLastError() == ERROR_FILE_NOT_FOUND) {
        removed = true;
        break;
      }
      Sleep(300);
    }
    if (!removed) {
      std::cerr << "Disposable profile cleanup failed.\n";
      result = 1;
    }
  }
  if (account.remove() != ERROR_SUCCESS || cleanup_logon != ERROR_SUCCESS) result = 1;
  return result;
}
