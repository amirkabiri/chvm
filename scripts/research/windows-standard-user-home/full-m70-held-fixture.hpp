#pragma once
#include "../../windows-m70-native/transaction.hpp"

// Harness only: stage reviewed input and run independent standard-user processes.
namespace full_m70_fixture {
constexpr auto spool_leaf = L"m70-reviewed.spool";
constexpr std::uint64_t spool_size = 314696613;
constexpr auto cold_mode = L"locate-m70";
constexpr auto writer_mode = L"install-m70";

static bool full_enabled() {
  std::array<wchar_t, 2> mode{};
  const auto count = GetEnvironmentVariableW(L"CHVM_TEST_OFFICIAL_M70", mode.data(),
                                             static_cast<DWORD>(mode.size()));
  if (count == 0) return false;
  need(count == 1 && mode[0] == L'1', "select only the fixed full M70 fixture mode");
  return true;
}

static void stage_readonly_spool(const wchar_t* runner_slot, const std::wstring& bootstrap) {
  std::wstring runner_path(runner_slot);
  if (!runner_path.empty() && runner_path.back() == L'\\') runner_path.pop_back();
  need(runner_path.size() > 3, "runner slot is not a drive root");
  Handle runner_directory(CreateFileW(runner_path.c_str(), read_directory, hold_directory, nullptr, OPEN_EXISTING,
                                     FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(runner_directory.value != INVALID_HANDLE_VALUE, "hold runner-owned spool directory",
       GetLastError());
  check_handle(runner_directory.value, true);
  Handle input(inert_tx::opened(runner_directory.value, L"m70-verified.spool", nt_open,
                                inert_tx::file_reader, false, FILE_SHARE_READ));
  LARGE_INTEGER length{};
  win(GetFileSizeEx(input.value, &length), "check runner spool length");
  need(length.QuadPart == static_cast<LONGLONG>(spool_size), "runner spool length is exact");
  const auto location = bootstrap + L"\\" + spool_leaf;
  Handle output(CreateFileW(location.c_str(), GENERIC_WRITE | FILE_READ_ATTRIBUTES, 0, nullptr, CREATE_NEW,
                            FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(output.value != INVALID_HANDLE_VALUE, "create fixed inherited read-only child spool", GetLastError());
  check_handle(output.value, false);
  std::array<unsigned char, 65536> data{};
  std::uint64_t copied = 0;
  while (copied < spool_size) {
    const auto want = static_cast<DWORD>((std::min)(spool_size - copied,
                                     static_cast<std::uint64_t>(data.size())));
    DWORD count = 0, done = 0;
    win(ReadFile(input.value, data.data(), want, &count, nullptr), "read bounded runner spool slice");
    need(count > 0 && count <= want, "runner spool slice has exact bounded progress");
    win(WriteFile(output.value, data.data(), count, &done, nullptr), "copy into protected fixed spool");
    need(done == count, "copied the full admitted spool slice");
    copied += done;
  }
  DWORD trailing = 0;
  win(ReadFile(input.value, data.data(), 1, &trailing, nullptr), "verify runner spool EOF");
  need(trailing == 0 && copied == spool_size, "only exact runner spool bytes were copied");
  win(FlushFileBuffers(output.value), "flush protected inert spool");
}

static std::unique_ptr<Handle> open_readonly_spool() {
  const auto path = executable_path();
  const auto slash = path.find_last_of(L'\\');
  need(slash != std::wstring::npos, "resolve the protected fixture bootstrap directory");
  const auto parent = path.substr(0, slash);
  Handle directory(CreateFileW(parent.c_str(), read_directory, hold_directory, nullptr, OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(directory.value != INVALID_HANDLE_VALUE, "hold the protected spool bootstrap root", GetLastError());
  check_handle(directory.value, true);
  const auto denied_writer = inert_tx::attempt(directory.value, spool_leaf, nt_open,
                                    FILE_WRITE_DATA, false, shared);
  Handle denied_if_opened(denied_writer.handle);
  need((!denied_writer.handle || denied_writer.handle == INVALID_HANDLE_VALUE) &&
       static_cast<DWORD>(denied_writer.status) == 0xC0000022,
       "standard worker has no write access to the published-input spool");
  auto file = std::make_unique<Handle>(inert_tx::opened(directory.value, spool_leaf, nt_open,
                                       inert_tx::file_reader, false, FILE_SHARE_READ));
  check_handle(file->value, false);
  BY_HANDLE_FILE_INFORMATION info{};
  win(GetFileInformationByHandle(file->value, &info), "verify direct spool handle");
  LARGE_INTEGER length{};
  win(GetFileSizeEx(file->value, &length), "verify exact staged spool length by handle");
  FILE_ID_INFO spool_id{};
  win(GetFileInformationByHandleEx(file->value, FileIdInfo, &spool_id, static_cast<DWORD>(sizeof(spool_id))),
      "check private spool's native object identity");
  need(info.nNumberOfLinks == 1 && length.QuadPart == static_cast<LONGLONG>(spool_size) &&
       identity(directory.value).VolumeSerialNumber == spool_id.VolumeSerialNumber,
       "consume only the fixed private spool identity and byte length");
  return file;
}

struct FixtureWorker {
  int install_m70(const chvm::m70_host::HostLease& host) {
    const auto spool = open_readonly_spool();
    chvm::m70_native::install_transaction(host, [&](unsigned char* bytes, DWORD wanted) -> DWORD {
      DWORD seen = 0;
      win(ReadFile(spool->value, bytes, wanted, &seen, nullptr), "read protected reviewed fixture spool");
      return seen;
    });
    return 0;
  }
  int locate_m70(const chvm::m70_host::HostLease&) { return 64; }
};

static DWORD run_worker(const wchar_t* role, const Account& account, DisposablePassword& password,
                        const std::wstring& bootstrap, const std::wstring& helper,
                        const std::wstring& expected_user, DWORD expected_code = 0) {
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION child{};
  auto command = quote(helper) + L" " + role;
  win(CreateProcessWithLogonW(account.name.c_str(), L".", password.value.c_str(), LOGON_WITH_PROFILE,
      helper.c_str(), command.data(), CREATE_SUSPENDED, nullptr, bootstrap.c_str(), &startup, &child),
      "start fixed same-user M70 evidence process");
  Handle process(child.hProcess), thread(child.hThread);
  try {
    check_primary_identity(process.value, expected_user);
    need(ResumeThread(thread.value) == 1, "resume only the admitted inert M70 evidence worker", GetLastError());
    need(WaitForSingleObject(process.value, 135000) == WAIT_OBJECT_0, "full M70 native evidence deadline");
    DWORD code = 1;
    win(GetExitCodeProcess(process.value, &code), "read full M70 worker outcome");
    need(code == expected_code, std::wstring_view(role) == writer_mode ? "full M70 writer worker failed" : "cold M70 worker status mismatch", code);
  } catch (...) {
    if (WaitForSingleObject(process.value, 0) != WAIT_OBJECT_0) {
      TerminateProcess(process.value, 96);
      WaitForSingleObject(process.value, 5000);
    }
    throw;
  }
  return child.dwProcessId;
}

}  // namespace full_m70_fixture
