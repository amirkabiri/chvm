// Disposable stock-runner test, not a production store or package helper.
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
  std::wstring name = L"chvmdiag" + random_hex().substr(0, 12);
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

static void exact_private(HANDLE h, const std::wstring& expected, bool directory) {
  check_handle(h, directory);
  if (!directory) {
    BY_HANDLE_FILE_INFORMATION info{};
    win(GetFileInformationByHandle(h, &info), "opened record metadata");
    need(info.nNumberOfLinks == 1, "private record has exactly one link");
  }
  PACL list = nullptr;
  PSID actual = nullptr;
  PSECURITY_DESCRIPTOR sd = nullptr;
  const DWORD status = GetSecurityInfo(h, SE_FILE_OBJECT,
    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
    &actual, nullptr, &list, nullptr, &sd);
  need(status == ERROR_SUCCESS, "read opened private security", status);
  PSID expected_sid = nullptr;
  const BOOL converted = ConvertStringSidToSidW(expected.c_str(), &expected_sid);
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  bool exact = converted && sd && actual && EqualSid(actual, expected_sid) &&
    GetSecurityDescriptorControl(sd, &control, &revision) &&
    (control & SE_DACL_PROTECTED) && list && IsValidAcl(list) && list->AceCount == 2;
  bool owner = false, system = false;
  if (exact) for (DWORD i = 0; i < 2; ++i) {
    void* raw = nullptr;
    if (!GetAce(list, i, &raw) || !raw) { exact = false; break; }
    const auto* head = static_cast<const ACE_HEADER*>(raw);
    if (head->AceType != ACCESS_ALLOWED_ACE_TYPE || head->AceFlags != 0 ||
        head->AceSize < sizeof(ACCESS_ALLOWED_ACE)) { exact = false; break; }
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    if (!IsValidSid(sid) || ace->Mask != FILE_ALL_ACCESS) { exact = false; break; }
    if (!owner && EqualSid(sid, expected_sid)) owner = true;
    else if (!system && IsWellKnownSid(sid, WinLocalSystemSid)) system = true;
    else { exact = false; break; }
  }
  if (expected_sid) LocalFree(expected_sid);
  if (sd) LocalFree(sd);
  need(exact && owner && system, "exact protected owner and SYSTEM DACL");
}

constexpr DWORD open_leaf = FILE_FLAG_OPEN_REPARSE_POINT;
constexpr DWORD shared = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

static void create_text(const std::wstring& path, Descriptor& acl, std::string_view bytes) {
  Handle h(CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ, &acl.attrs,
    CREATE_NEW, open_leaf | FILE_FLAG_WRITE_THROUGH, nullptr));
  need(h.value != INVALID_HANDLE_VALUE, "create fixed fixture file", GetLastError());
  check_handle(h.value, false);
  DWORD written = 0;
  win(WriteFile(h.value, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr),
      "write literal fixture bytes");
  need(written == bytes.size(), "write complete fixture bytes");
  win(FlushFileBuffers(h.value), "flush synthetic file");
}

static void read_text(const std::wstring& path, std::string_view bytes,
                      const std::wstring* expected_owner = nullptr) {
  Handle h(CreateFileW(path.c_str(), GENERIC_READ | (expected_owner ? READ_CONTROL : 0),
    shared, nullptr, OPEN_EXISTING, open_leaf, nullptr));
  need(h.value != INVALID_HANDLE_VALUE, "read fixture file", GetLastError());
  if (expected_owner) exact_private(h.value, *expected_owner, false);
  else check_handle(h.value, false);
  char buffer[32]{};
  DWORD read = 0;
  win(ReadFile(h.value, buffer, static_cast<DWORD>(sizeof(buffer)), &read, nullptr),
      "read literal fixture bytes");
  need(std::string_view(buffer, read) == bytes, "unchanged exact fixture bytes");
}

static void denied(const std::wstring& path, DWORD access, DWORD creation, DWORD flags,
                   const char* stage) {
  Handle h(CreateFileW(path.c_str(), access, shared, nullptr, creation, flags, nullptr));
  const DWORD error = GetLastError();
  need(h.value == INVALID_HANDLE_VALUE && error == ERROR_ACCESS_DENIED, stage,
       h.value == INVALID_HANDLE_VALUE ? error : ERROR_SUCCESS);
}

int wmain() {
  Account owner, reader;
  DWORD logon_cleanup = ERROR_SUCCESS;
  std::wstring base, dir, control, record, new_file;
  bool base_created = false, dir_created = false;
  int result = 0;
  try {
    owner.create(logon_cleanup);
    reader.create(logon_cleanup);
    require_standard(owner.token.value);
    require_standard(reader.token.value);
    Handle runner;
    win(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &runner.value), "runner token");
    const auto a = user_sid(owner.token.value), b = user_sid(reader.token.value);
    const auto harness = user_sid(runner.value);
    need(a != b && a != harness && b != harness, "three distinct identities");

    wchar_t temp[MAX_PATH]{};
    const DWORD length = GetTempPathW(MAX_PATH, temp);
    need(length >= 3 && length < MAX_PATH && temp[1] == L':' && temp[2] == L'\\',
         "local temporary base");
    const wchar_t root[]{temp[0], L':', L'\\', L'\0'};
    need(GetDriveTypeW(root) == DRIVE_FIXED, "fixed local drive");
    base = std::wstring(temp) + L"chvm-diagnostics-" + random_hex();
    dir = base + L"\\private";
    control = base + L"\\shared-control.txt";
    record = dir + L"\\record.txt";
    new_file = dir + L"\\unexpected-create.txt";
    Descriptor parent(L"D:P(A;;FA;;;SY)(A;;FA;;;" + harness + L")(A;;FA;;;" + a +
                      L")(A;;GRGX;;;" + b + L")");
    win(CreateDirectoryW(base.c_str(), &parent.attrs), "create fresh fixture parent");
    base_created = true;
    Descriptor shared_control(L"D:P(A;;FA;;;SY)(A;;FA;;;" + harness + L")(A;;FR;;;" + b +
                              L")");
    create_text(control, shared_control, "shared-control");
    Descriptor private_acl(L"O:" + a + L"D:P(A;;FA;;;SY)(A;;FA;;;" + a + L")");
    {
      Impersonation run(owner.token.value);
      win(CreateDirectoryW(dir.c_str(), &private_acl.attrs), "owner creates private folder");
      dir_created = true;
      Handle folder(CreateFileW(dir.c_str(), READ_CONTROL | FILE_READ_ATTRIBUTES, shared,
        nullptr, OPEN_EXISTING, open_leaf | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
      need(folder.value != INVALID_HANDLE_VALUE, "owner opens private folder", GetLastError());
      exact_private(folder.value, a, true);
      create_text(record, private_acl, "owner-record");
      read_text(record, "owner-record", &a);
    }
    {
      Impersonation run(reader.token.value);
      read_text(control, "shared-control");
      denied(dir, FILE_LIST_DIRECTORY, OPEN_EXISTING, open_leaf | FILE_FLAG_BACKUP_SEMANTICS,
             "second standard user cannot list the private directory");
      denied(record, GENERIC_READ, OPEN_EXISTING, open_leaf,
             "second standard user cannot read the existing record");
      denied(record, GENERIC_WRITE, OPEN_EXISTING, open_leaf,
             "second standard user cannot open the existing record for overwrite");
      denied(new_file, GENERIC_WRITE, CREATE_NEW, open_leaf,
             "second standard user cannot create a record");
    }
    {
      Impersonation run(owner.token.value);
      read_text(record, "owner-record", &a);
      win(DeleteFileW(record.c_str()), "owner removes literal file");
      win(RemoveDirectoryW(dir.c_str()), "owner removes private directory");
      dir_created = false;
    }
    std::cout << "Protected NTFS handle checks passed; second standard token read the shared "
      "control but was denied private listing/read/write/create. Owner bytes remained exact.\n";
  } catch (const Failure& failure) {
    std::cerr << "Fixture failure: " << failure.stage << " (" << failure.code << ")\n";
    result = 1;
  }
  if (dir_created && owner.token.value != INVALID_HANDLE_VALUE) {
    if (ImpersonateLoggedOnUser(owner.token.value)) {
      DeleteFileW(new_file.c_str());
      DeleteFileW(record.c_str());
      if (!RemoveDirectoryW(dir.c_str())) result = 1;
      if (!RevertToSelf()) TerminateProcess(GetCurrentProcess(), 91);
    } else result = 1;
  }
  if (base_created) {
    DeleteFileW(control.c_str());
    if (!RemoveDirectoryW(base.c_str())) {
      std::cerr << "Fixture cleanup failed for owned scratch directory.\n";
      result = 1;
    }
  }
  const DWORD owner_cleanup = owner.remove(), reader_cleanup = reader.remove();
  if (owner_cleanup || reader_cleanup || logon_cleanup) {
    std::cerr << "Temporary account cleanup required attention on the disposable runner.\n";
    result = 1;
  }
  return result;
}
