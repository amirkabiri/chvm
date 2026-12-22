// Disposable stock-runner test, not a production store or package helper.
// Temporary-account scaffolding follows research PR #390 in this repo.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <lm.h>
#include <sddl.h>
#include <array>
#include <iostream>
#include <string>
#include <string_view>
#include <vector>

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

struct Descriptor {
  PSECURITY_DESCRIPTOR value = nullptr;
  SECURITY_ATTRIBUTES attrs{};
  explicit Descriptor(const std::wstring& sddl) {
    win(ConvertStringSecurityDescriptorToSecurityDescriptorW(
          sddl.c_str(), SDDL_REVISION_1, &value, nullptr), "descriptor");
    attrs = {static_cast<DWORD>(sizeof(attrs)), value, FALSE};
  }
  ~Descriptor() { if (value) LocalFree(value); }
};

struct Impersonation {
  explicit Impersonation(HANDLE token) {
    win(ImpersonateLoggedOnUser(token), "impersonate standard identity");
  }
  ~Impersonation() {
    if (!RevertToSelf()) TerminateProcess(GetCurrentProcess(), 91);
  }
};

static std::wstring random_hex() {
  std::array<UCHAR, 16> bytes{};
  const NTSTATUS status = BCryptGenRandom(nullptr, bytes.data(),
    static_cast<ULONG>(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
  need(status >= 0, "random fixture nonce", static_cast<DWORD>(status));
  constexpr wchar_t hex[] = L"0123456789abcdef";
  std::wstring out;
  for (const auto byte : bytes) {
    out += hex[byte >> 4];
    out += hex[byte & 15];
  }
  return out;
}

struct Account {
  std::wstring name = L"chvmownr" + random_hex().substr(0, 12);
  Handle token;
  bool created = false;
  bool create(DWORD& cleanup_error) {
    std::wstring password = L"1Aa!" + random_hex();
    USER_INFO_1 info{};
    info.usri1_name = name.data();
    info.usri1_password = password.data();
    info.usri1_priv = USER_PRIV_USER;
    info.usri1_flags = UF_SCRIPT;
    DWORD invalid_field = 0;
    const auto result = NetUserAdd(nullptr, 1, reinterpret_cast<LPBYTE>(&info),
                                   &invalid_field);
    created = result == NERR_Success;
    const BOOL logon = created && LogonUserW(name.c_str(), L".", password.c_str(),
      LOGON32_LOGON_NETWORK, LOGON32_PROVIDER_DEFAULT, &token.value);
    const DWORD logon_error = logon ? ERROR_SUCCESS : GetLastError();
    SecureZeroMemory(password.data(), password.size() * sizeof(wchar_t));
    if (created && !logon) cleanup_error = remove();
    need(result == NERR_Success, "create temporary standard account", result);
    need(logon != FALSE, "log on temporary account locally", logon_error);
    return true;
  }
  DWORD remove() {
    if (!created) return ERROR_SUCCESS;
    const auto code = NetUserDel(nullptr, name.c_str());
    if (code == NERR_Success) created = false;
    return code;
  }
  ~Account() { if (created) remove(); }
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

static const char* token_owner_category(HANDLE token) {
  const auto user = token_info(token, TokenUser);
  const auto owner = token_info(token, TokenOwner);
  auto* a = reinterpret_cast<const TOKEN_USER*>(user.data())->User.Sid;
  auto* b = reinterpret_cast<const TOKEN_OWNER*>(owner.data())->Owner;
  need(IsValidSid(a) && IsValidSid(b), "valid token SID types");
  if (EqualSid(a, b)) return "current-user";
  if (IsWellKnownSid(b, WinBuiltinAdministratorsSid)) return "administrators";
  return "other";
}

static void require_standard_identity(HANDLE token) {
  require_standard(token);
  const auto groups = token_info(token, TokenGroups);
  const auto* list = reinterpret_cast<const TOKEN_GROUPS*>(groups.data());
  need(list->GroupCount <= 256, "bounded token groups");
  for (DWORD i = 0; i < list->GroupCount; ++i) {
    const auto& entry = list->Groups[i];
    need(IsValidSid(entry.Sid), "valid group SID");
    need(!IsWellKnownSid(entry.Sid, WinBuiltinAdministratorsSid),
         "disposable user has no Administrators group, including disabled groups");
  }
  const auto elevation = token_info(token, TokenElevation);
  need(!reinterpret_cast<const TOKEN_ELEVATION*>(elevation.data())->TokenIsElevated,
       "disposable token must be unelevated");
  need(std::string_view(token_owner_category(token)) == "current-user",
       "disposable token's default owner equals its user");
}

struct LocalDescriptor {
  PSECURITY_DESCRIPTOR value = nullptr;
  ~LocalDescriptor() { if (value) LocalFree(value); }
};

static constexpr DWORD shared = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
static constexpr DWORD leaf = FILE_FLAG_OPEN_REPARSE_POINT;

static void exact_object(const std::wstring& name, const std::wstring& owner,
                         bool directory, bool root) {
  Handle object(CreateFileW(name.c_str(), READ_CONTROL | FILE_READ_ATTRIBUTES, shared,
    nullptr, OPEN_EXISTING, leaf | (directory ? FILE_FLAG_BACKUP_SEMANTICS : 0), nullptr));
  need(object.value != INVALID_HANDLE_VALUE, "open synthetic fixture object", GetLastError());
  check_handle(object.value, directory);
  PACL acl = nullptr;
  PSID actual = nullptr;
  LocalDescriptor sd;
  const auto status = GetSecurityInfo(object.value, SE_FILE_OBJECT,
    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
    &actual, nullptr, &acl, nullptr, &sd.value);
  need(status == ERROR_SUCCESS, "inspect synthetic held handle", status);
  PSID expected = nullptr;
  win(ConvertStringSidToSidW(owner.c_str(), &expected), "resolve expected owner");
  const bool same_owner = actual && IsValidSid(actual) && EqualSid(actual, expected);
  LocalFree(expected);
  need(same_owner, "exact fixture user ownership");
  SECURITY_DESCRIPTOR_CONTROL flags{};
  DWORD revision = 0;
  win(GetSecurityDescriptorControl(sd.value, &flags, &revision), "query descriptor flags");
  need(((flags & SE_DACL_PROTECTED) != 0) == root && acl && IsValidAcl(acl) && acl->AceCount == 2,
       "exact root protection and rule count");
  const DWORD wanted = (root ? 0 : INHERITED_ACE) |
    (directory ? (CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE) : 0);
  bool user = false, system = false;
  for (DWORD index = 0; index < acl->AceCount; ++index) {
    void* raw = nullptr;
    win(GetAce(acl, index, &raw), "read fixture rule");
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    need(header && header->AceType == ACCESS_ALLOWED_ACE_TYPE && header->AceFlags == wanted &&
      header->AceSize >= sizeof(ACCESS_ALLOWED_ACE), "exact allow and inheritance flags");
    const auto* entry = static_cast<const ACCESS_ALLOWED_ACE*>(raw);
    PSID principal = const_cast<DWORD*>(&entry->SidStart);
    need(IsValidSid(principal) && entry->Mask == FILE_ALL_ACCESS, "exact trust mask");
    if (!user && EqualSid(principal, actual)) user = true;
    else if (!system && IsWellKnownSid(principal, WinLocalSystemSid)) system = true;
    else throw Failure{"unexpected rule principal", 0};
  }
  need(user && system, "only user and system principal");
}

static void write_text(const std::wstring& target, std::string_view content) {
  Handle h(CreateFileW(target.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
       CREATE_NEW, leaf, nullptr));
  need(h.value != INVALID_HANDLE_VALUE, "create inherited fixture file", GetLastError());
  DWORD size = 0;
  win(WriteFile(h.value, content.data(), static_cast<DWORD>(content.size()), &size, nullptr),
      "write inert fixture");
  need(size == content.size(), "exact fixture write");
}

static void read_text(const std::wstring& path, std::string_view expected) {
  Handle h(CreateFileW(path.c_str(), GENERIC_READ, shared, nullptr, OPEN_EXISTING, leaf, nullptr));
  need(h.value != INVALID_HANDLE_VALUE, "open inert fixture bytes", GetLastError());
  char bytes[32]{};
  DWORD count = 0;
  win(ReadFile(h.value, bytes, static_cast<DWORD>(sizeof(bytes)), &count, nullptr), "read inert fixture");
  need(std::string_view(bytes, count) == expected, "exact inert bytes");
}

int wmain() {
  Account account;
  DWORD cleanup_logon = ERROR_SUCCESS;
  std::wstring base, private_root;
  bool base_created = false, root_created = false;
  int result = 0;
  try {
    account.create(cleanup_logon);
    require_standard_identity(account.token.value);
    Handle runner;
    win(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &runner.value), "read runner token");
    const auto user = user_sid(account.token.value), harness = user_sid(runner.value);
    need(user != harness, "runner and disposable user are distinct");
    std::cout << "Runner token default owner category: " << token_owner_category(runner.value) << "\n";
    std::cout << "Disposable token: ordinary user, default owner verified equal to token user.\n";

    wchar_t temp[MAX_PATH]{};
    const DWORD count = GetTempPathW(MAX_PATH, temp);
    need(count >= 3 && count < MAX_PATH && temp[1] == L':' && temp[2] == L'\\',
         "local temporary fixture base");
    const wchar_t drive[]{temp[0], L':', L'\\', L'\0'};
    need(GetDriveTypeW(drive) == DRIVE_FIXED, "fixed local volume");
    base = std::wstring(temp) + L"chvm-standard-owner-" + random_hex();
    private_root = base + L"\\private";
    const auto dir = private_root + L"\\state";
    const auto lock = dir + L"\\lock-canary";
    const auto record = dir + L"\\receipt.txt";
    const auto stage = dir + L"\\staged.txt";

    Descriptor parent(L"D:P(A;;FA;;;SY)(A;;FA;;;" + harness + L")(A;;FA;;;" + user + L")");
    win(CreateDirectoryW(base.c_str(), &parent.attrs), "create fresh fixture parent");
    base_created = true;
    {
      Impersonation ordinary(account.token.value);
      // Assert the actual active identity, not just the login response token.
      Handle active;
      win(OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &active.value),
          "inspect actual standard impersonation token");
      require_standard_identity(active.value);
      need(user_sid(active.value) == user, "active fixture identity unchanged");
      Descriptor private_acl(L"O:" + user + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + user + L")");
      win(CreateDirectoryW(private_root.c_str(), &private_acl.attrs), "create explicit owner root");
      root_created = true;
      exact_object(private_root, user, true, true);
      win(CreateDirectoryW(dir.c_str(), nullptr), "create ordinary inherited directory");
      win(CreateDirectoryW(lock.c_str(), nullptr), "create ordinary inherited lock directory");
      exact_object(dir, user, true, false);
      exact_object(lock, user, true, false);
      write_text(record, "before");
      write_text(stage, "after");
      exact_object(record, user, false, false);
      exact_object(stage, user, false, false);
      win(MoveFileExW(stage.c_str(), record.c_str(), MOVEFILE_REPLACE_EXISTING),
          "replace inert receipt using same-directory rename");
      exact_object(record, user, false, false);
      read_text(record, "after");
      win(RemoveDirectoryW(lock.c_str()), "release synthetic lock");
      win(DeleteFileW(record.c_str()), "remove inert receipt");
      win(RemoveDirectoryW(dir.c_str()), "empty inert state");
      win(RemoveDirectoryW(private_root.c_str()), "remove private fixture root");
      root_created = false;
    }
    win(RemoveDirectoryW(base.c_str()), "remove fixture parent");
    base_created = false;
    std::cout << "Standard-token owner and exact inherited DACL passed before and after same-root replacement.\n";
  } catch (const Failure& failure) {
    std::cerr << failure.stage << " (" << failure.code << ")\n";
    result = 1;
  }
  if (root_created && ImpersonateLoggedOnUser(account.token.value)) {
    const auto dir = private_root + L"\\state";
    DeleteFileW((dir + L"\\receipt.txt").c_str());
    DeleteFileW((dir + L"\\staged.txt").c_str());
    RemoveDirectoryW((dir + L"\\lock-canary").c_str());
    RemoveDirectoryW(dir.c_str());
    RemoveDirectoryW(private_root.c_str());
    if (!RevertToSelf()) TerminateProcess(GetCurrentProcess(), 91);
  }
  if (base_created && !RemoveDirectoryW(base.c_str())) result = 1;
  if (account.remove() != ERROR_SUCCESS || cleanup_logon != ERROR_SUCCESS) {
    std::cerr << "Disposable account cleanup failed.\n";
    result = 1;
  }
  return result;
}
