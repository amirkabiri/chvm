#pragma once
#include <thread>
#include "../../windows-m70-native/worker.hpp"

// Harness only: stage reviewed input and run independent standard-user processes.
namespace full_m70_fixture {
constexpr auto spool_leaf = L"m70-reviewed.spool";
constexpr std::uint64_t spool_size = 314696613;
constexpr auto cold_mode = L"locate-m70";
constexpr auto writer_mode = L"install-m70";
constexpr auto transport_mode = L"--standalone-m70-pipe-fixture";
constexpr auto interruption_mode = L"--standalone-m70-interrupted-pipe-fixture";
constexpr std::uint64_t interrupted_bytes = 13;  // 8-byte header plus 5 bytes of first fixed member.
constexpr auto standalone_leaf = L"chvm-m70-standalone.exe";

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

static void close_held(Handle& handle) noexcept {
  if (handle.value && handle.value != INVALID_HANDLE_VALUE) CloseHandle(handle.value);
  handle.value = INVALID_HANDLE_VALUE;
}

struct HandleList {
  LPPROC_THREAD_ATTRIBUTE_LIST value = nullptr;
  bool initialized = false;
  explicit HandleList() {
    SIZE_T size = 0;
    const auto probe = InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    need(!probe && GetLastError() == ERROR_INSUFFICIENT_BUFFER && size > 0 && size <= 65536,
         "bounded startup handle-list size");
    value = static_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(HeapAlloc(GetProcessHeap(), 0, size));
    need(value != nullptr, "allocate startup handle list");
    if (!InitializeProcThreadAttributeList(value, 1, 0, &size)) {
      const auto error = GetLastError();
      HeapFree(GetProcessHeap(), 0, value);
      value = nullptr;
      throw Failure{"initialize startup handle list", error};
    }
    initialized = true;
  }
  HandleList(const HandleList&) = delete;
  HandleList& operator=(const HandleList&) = delete;
  ~HandleList() {
    if (initialized) DeleteProcThreadAttributeList(value);
    if (value) HeapFree(GetProcessHeap(), 0, value);
  }
};

static bool inheritable(const Handle& handle) {
  DWORD flags = 0;
  win(GetHandleInformation(handle.value, &flags), "inspect exact fixture handle inheritance");
  return (flags & HANDLE_FLAG_INHERIT) != 0;
}

static DWORD pump_reviewed_spool(HANDLE input, Handle& output, bool interrupt) noexcept {
  const auto limit = interrupt ? interrupted_bytes : spool_size;
  // Finish the exact positional stream (including the EOF) before the final
  // handle closes. No filesystem names are sent into the child.
  std::array<unsigned char, 65536> bytes{};
  std::uint64_t total = 0;
  DWORD result = ERROR_SUCCESS;
  while (total < limit) {
    const auto count = static_cast<DWORD>((std::min)(limit - total,
                                       static_cast<std::uint64_t>(bytes.size())));
    DWORD seen = 0, written = 0;
    if (!ReadFile(input, bytes.data(), count, &seen, nullptr)) { result = GetLastError(); break; }
    if (seen == 0 || seen > count) { result = ERROR_BAD_LENGTH; break; }
    if (!WriteFile(output.value, bytes.data(), seen, &written, nullptr)) {
      result = GetLastError();
      break;
    }
    if (written != seen) { result = ERROR_WRITE_FAULT; break; }
    total += written;
  }
  if (result == ERROR_SUCCESS && !interrupt) {
    DWORD trailing = 0;
    if (!ReadFile(input, bytes.data(), 1, &trailing, nullptr)) result = GetLastError();
    else if (trailing != 0 || total != spool_size) result = ERROR_BAD_LENGTH;
  }
  close_held(output);
  return result;
}

struct UntouchedAttempt {
  Handle store, attempt, payload, first;
  FILE_ID_INFO attempt_id{}, payload_id{}, file_id{};
  std::array<char, 5> bytes{};
  PSID owner;

  explicit UntouchedAttempt(const chvm::m70_host::HostLease& host) : owner(host.owner()) {
    store.value = inert_tx::opened(host.local_app_data(), L"chvm-windows-x64-m70-v2", nt_open,
                                  read_directory, true);
    const auto store_id = inert_tx::admitted(store.value, owner, host.local_app_data_id(), true, true);
    attempt.value = inert_tx::opened(store.value, L"attempt-a", nt_open, read_directory, true);
    attempt_id = inert_tx::admitted(attempt.value, owner, store_id, true);
    payload.value = inert_tx::opened(attempt.value, L"held-payload", nt_open, read_directory, true);
    payload_id = inert_tx::admitted(payload.value, owner, attempt_id, true);
    first.value = inert_tx::opened(payload.value, L"70.0.3538.0.manifest", nt_open, inert_tx::file_reader,
                                    false, FILE_SHARE_READ);
    file_id = inert_tx::admitted(first.value, owner, payload_id, false);
    bytes = bounded_prefix(first.value);
    inert_tx::absent(attempt.value, inert_tx::final_receipt_leaf, false);
  }

  static std::array<char, 5> bounded_prefix(HANDLE file) {
    std::array<char, 6> input{};
    DWORD got = 0;
    win(ReadFile(file, input.data(), static_cast<DWORD>(input.size()), &got, nullptr),
        "read held incomplete fixed file");
    need(got == 5, "interrupted attempt contains only the five written data bytes");
    std::array<char, 5> result{};
    std::copy_n(input.data(), result.size(), result.data());
    return result;
  }

  void verify() const {
    Handle reopen(inert_tx::opened(store.value, L"attempt-a", nt_open, read_directory, true));
    need(identical(attempt_id, inert_tx::admitted(reopen.value, owner, attempt_id, true)),
         "recovery preserved the first attempt identity");
    Handle rebound_payload(inert_tx::opened(reopen.value, L"held-payload", nt_open, read_directory, true));
    need(identical(payload_id, inert_tx::admitted(rebound_payload.value, owner, attempt_id, true)),
         "recovery preserved the incomplete payload root identity");
    Handle rebound_file(inert_tx::opened(rebound_payload.value, L"70.0.3538.0.manifest", nt_open,
                          inert_tx::file_reader, false, FILE_SHARE_READ));
    need(identical(file_id, inert_tx::admitted(rebound_file.value, owner, payload_id, false)) &&
         bounded_prefix(rebound_file.value) == bytes,
         "cold retry preserved the exact first file identity and all incomplete bytes");
    inert_tx::absent(reopen.value, inert_tx::final_receipt_leaf, false);
  }
};

static int run_standalone_writer(bool interrupt) {
  // Validate the current standard token and real Known Folder independently
  // before it may become the pipe producer. Do not use an administrator to
  // produce a handle inheritable by another user's process.
  const auto host = chvm::m70_host::HostLease::current_user();
  const auto preserved = interrupt ? nullptr : std::make_unique<UntouchedAttempt>(host);
  const auto expected_user = own_user();
  auto spool = open_readonly_spool();
  const auto running_helper = executable_path();
  const auto slash = running_helper.find_last_of(L'\\');
  need(slash != std::wstring::npos, "fixed fixture bootstrap folder");
  const auto bootstrap = running_helper.substr(0, slash);
  const auto child_image = bootstrap + L"\\" + standalone_leaf;
  Handle image(CreateFileW(child_image.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  need(image.value != INVALID_HANDLE_VALUE, "hold exact standalone fixture image", GetLastError());
  check_handle(image.value, false);

  Handle original_read, send_bytes, inherited_read;
  win(CreatePipe(&original_read.value, &send_bytes.value, nullptr, 65536), "create private unnamed spool pipe");
  win(DuplicateHandle(GetCurrentProcess(), original_read.value, GetCurrentProcess(),
       &inherited_read.value, 0, TRUE, DUPLICATE_SAME_ACCESS), "expose only exact read endpoint to child");
  close_held(original_read);
  SECURITY_ATTRIBUTES attrs{static_cast<DWORD>(sizeof(attrs)), nullptr, TRUE};
  Handle no_output(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                               &attrs, OPEN_EXISTING, 0, nullptr));
  need(no_output.value != INVALID_HANDLE_VALUE && GetFileType(no_output.value) == FILE_TYPE_CHAR,
       "fixed inherited null output handle", GetLastError());
  need(inheritable(inherited_read) && inheritable(no_output) && !inheritable(send_bytes) &&
       !inheritable(*spool) && !inheritable(image), "only reader and NUL sink are inheritable");
  std::array<HANDLE, 2> exact_handles{inherited_read.value, no_output.value};
  HandleList list;
  win(UpdateProcThreadAttribute(list.value, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
      exact_handles.data(), sizeof(exact_handles), nullptr, nullptr), "restrict to pipe reader and null output");

  Handle job(CreateJobObjectW(nullptr, nullptr));
  need(job.value && job.value != INVALID_HANDLE_VALUE, "private fixture child job", GetLastError());
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION policy{};
  policy.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
  policy.BasicLimitInformation.ActiveProcessLimit = 1;
  win(SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &policy,
                             static_cast<DWORD>(sizeof(policy))), "bounded single-child job");
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = static_cast<DWORD>(sizeof(startup));
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = inherited_read.value;
  startup.StartupInfo.hStdOutput = no_output.value;
  startup.StartupInfo.hStdError = no_output.value;
  startup.lpAttributeList = list.value;
  PROCESS_INFORMATION child{};
  auto command = quote(child_image) + L" " + writer_mode;
  win(CreateProcessW(child_image.c_str(), command.data(), nullptr, nullptr, TRUE,
       EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW, nullptr, bootstrap.c_str(),
       &startup.StartupInfo, &child), "start exact standalone installer with restricted inherited stdin");
  Handle process(child.hProcess), thread(child.hThread);
  try {
    close_held(inherited_read);
    close_held(no_output);
    win(AssignProcessToJobObject(job.value, process.value), "contain standalone installer to one bounded process");
    check_primary_identity(process.value, expected_user);
    need(ResumeThread(thread.value) == 1, "resume only the same verified standard user", GetLastError());
    DWORD pipe_result = ERROR_GEN_FAILURE;
    std::jthread pump([&] { pipe_result = pump_reviewed_spool(spool->value, send_bytes, interrupt); });
    const auto done = WaitForSingleObject(process.value, 100000);
    if (done != WAIT_OBJECT_0) {
      TerminateJobObject(job.value, 96);
      CancelSynchronousIo(pump.native_handle());
    }
    pump.join();
    need(done == WAIT_OBJECT_0, "standalone installer pipe deadline", done);
    DWORD status = 1;
    win(GetExitCodeProcess(process.value, &status), "read standalone installer exit");
    need(status == (interrupt ? 65u : 0u), "standalone installer interrupted/retry status mismatch", status);
    need(pipe_result == ERROR_SUCCESS, "send entire independently verified spool on allowed stdin", pipe_result);
  } catch (...) {
    if (WaitForSingleObject(process.value, 0) != WAIT_OBJECT_0) {
      TerminateProcess(process.value, 96);
      WaitForSingleObject(process.value, 5000);
    }
    throw;
  }
  if (preserved) preserved->verify();
  return 0;
}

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
    need(code == expected_code, (std::wstring_view(role) == transport_mode || std::wstring_view(role) == interruption_mode) ? "M70 pipe fixture failed" : "standalone lookup/status mismatch", code);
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
