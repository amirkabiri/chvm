#include "probe-common.hpp"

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
