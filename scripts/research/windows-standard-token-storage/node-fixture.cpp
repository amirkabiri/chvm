#include "probe-common.hpp"

struct SecretInMemory {
  std::wstring value;
  void clear() {
    SecureZeroMemory(value.data(), value.size() * sizeof(wchar_t));
    value.clear();
  }
  ~SecretInMemory() { clear(); }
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

static void check_fixed_leaf(const std::wstring& root) {
  need(root.ends_with(L"\\work\\private") && root.size() <= 220,
       "fixed private fixture leaf");
}

static void fixture_local(const std::wstring& phase, const std::wstring& root) {
  check_fixed_leaf(root);
  const auto own = own_user();
  check_primary_identity(GetCurrentProcess(), own);
  if (phase == L"--make-root") {
    Descriptor private_acl(L"O:" + own + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + own + L")");
    win(CreateDirectoryW(root.c_str(), &private_acl.attrs), "create exact private fixture root");
    exact_object(root, own, true, true);
    return;
  }
  need(phase == L"--during" || phase == L"--final", "fixed fixture inspection phase");
  exact_object(root, own, true, true);
  for (const auto* rel : { L"\\installs", L"\\profiles", L"\\logs", L"\\tmp",
                          L"\\installs\\42.0.0.0" }) {
    exact_object(root + rel, own, true, false);
  }
  for (const auto* rel : { L"\\chvm.lock", L"\\installed.json",
                          L"\\installs\\42.0.0.0\\marker.txt" }) {
    exact_object(root + rel, own, false, false);
  }
  if (phase == L"--during") {
    exact_object(root + L"\\chvm.lock.lock", own, true, false);
    exact_object(root + L"\\tmp\\stage-canary", own, true, false);
    exact_object(root + L"\\tmp\\stage-canary\\marker.txt", own, false, false);
  } else {
    const DWORD found = GetFileAttributesW((root + L"\\chvm.lock.lock").c_str());
    need(found == INVALID_FILE_ATTRIBUTES && GetLastError() == ERROR_FILE_NOT_FOUND,
         "ordinary lock directory gone after release");
  }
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

static void checked_process(const std::wstring& exe, std::wstring command,
                            const std::wstring& cwd, Account& account,
                            const std::wstring& expected, SecretInMemory& password) {
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION child{};
  const BOOL created = CreateProcessWithLogonW(account.name.c_str(), L".", password.value.c_str(),
    0, exe.c_str(), command.data(), CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr,
    cwd.c_str(), &startup, &child);
  const DWORD error = created ? ERROR_SUCCESS : GetLastError();
  password.clear();
  need(created != FALSE, "start actual disposable standard-user Node process", error);
  Handle process(child.hProcess), thread(child.hThread);
  try {
    check_primary_identity(process.value, expected);
    std::cout << "Verified actual Node primary token: disposable standard user, matching default owner, no Administrators or elevation.\n";
    need(ResumeThread(thread.value) == 1, "start verified fixture main thread", GetLastError());
    need(WaitForSingleObject(process.value, 45000) == WAIT_OBJECT_0, "ordinary storage fixture exited by deadline");
    DWORD code = 1;
    win(GetExitCodeProcess(process.value, &code), "read ordinary storage test result");
    need(code == 0, "standard Node storage test", code);
  } catch (...) {
    if (WaitForSingleObject(process.value, 0) != WAIT_OBJECT_0) {
      TerminateProcess(process.value, 92);
      WaitForSingleObject(process.value, 5000);
    }
    throw;
  }
}

int wmain(int argc, wchar_t** argv) {
  if (argc == 3 && std::wstring_view(argv[1]).starts_with(L"--")) {
    try {
      fixture_local(argv[1], argv[2]);
      return 0;
    } catch (const Failure& error) {
      std::cerr << error.stage << " (" << error.code << ")\n";
      return 1;
    }
  }
  Account account;
  SecretInMemory password;
  DWORD cleanup_logon = ERROR_SUCCESS;
  std::wstring base, work;
  bool base_created = false, work_created = false;
  int result = 0;
  try {
    need(argc == 3, "supply stock Node and standalone fixture bundle paths");
    account.create(cleanup_logon, &password.value);
    require_standard_identity(account.token.value);
    const auto expected = user_sid(account.token.value), harness = own_user();
    need(expected != harness, "distinct fixture and harness identities");

    wchar_t temp[MAX_PATH]{};
    const DWORD count = GetTempPathW(MAX_PATH, temp);
    need(count >= 3 && count < MAX_PATH && temp[1] == L':' && temp[2] == L'\\',
         "local temporary fixture base");
    const wchar_t drive[]{temp[0], L':', L'\\', L'\0'};
    need(GetDriveTypeW(drive) == DRIVE_FIXED, "fixed local volume");
    base = std::wstring(temp) + L"chvm-standard-node-" + random_hex();
    work = base + L"\\work";
    const auto root = work + L"\\private";
    check_fixed_leaf(root);
    Descriptor base_acl(L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + harness +
                        L")(A;OICI;GRGX;;;" + expected + L")");
    win(CreateDirectoryW(base.c_str(), &base_acl.attrs), "create scratch with read-only fixture inputs for standard user");
    base_created = true;
    Descriptor work_acl(L"D:P(A;;FA;;;SY)(A;;FA;;;" + harness + L")(A;;FA;;;" + expected + L")");
    win(CreateDirectoryW(work.c_str(), &work_acl.attrs), "create separate synthetic work parent");
    work_created = true;
    const auto node = base + L"\\node.exe";
    const auto bundle = base + L"\\fixture.cjs";
    const auto verifier = base + L"\\acl-verifier.exe";
    copy_fixture(argv[1], node);
    copy_fixture(argv[2], bundle);
    copy_fixture(executable_path().c_str(), verifier);
    checked_process(node, quote(node) + L" " + quote(bundle) + L" " + quote(root) + L" " + quote(verifier),
                    base, account, expected, password);
    std::cout << "Actual standard-user Node process passed real registry, lock, ownership and rename assertions.\n";
  } catch (const Failure& error) {
    std::cerr << error.stage << " (" << error.code << ")\n";
    result = 1;
  }
  // The child owns and cleans its protected private root. Do not change
  // ownership or broaden sharing when a failed child leaves a fixture.
  if (work_created && !RemoveDirectoryW(work.c_str())) result = 1;
  if (base_created) {
    for (const auto* leaf_name : { L"\\fixture.cjs", L"\\node.exe", L"\\acl-verifier.exe" }) {
      const auto path = base + leaf_name;
      if (!DeleteFileW(path.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND) result = 1;
    }
    if (!RemoveDirectoryW(base.c_str())) result = 1;
  }
  if (account.remove() != ERROR_SUCCESS || cleanup_logon != ERROR_SUCCESS) result = 1;
  return result;
}
