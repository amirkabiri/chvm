#pragma once

// This file is included only by the disposable test harness. One fixed
// self-child writes one byte and exits. No browser, process attachment,
// external target, process-memory/context access, job, or privilege change.
namespace inert_debug_detach_fixture {
namespace host = chvm::m70_synthetic_host;
namespace io = chvm::m70_synthetic_io;
constexpr wchar_t controller_role[] = L"--m70-inert-debug-detach";
constexpr wchar_t child_role[] = L"--m70-inert-detach-marker";
constexpr char marker = 'W';
constexpr DWORD wait_ms = 8000;

static FILE_ID_INFO file_id(HANDLE handle) {
  FILE_ID_INFO id{};
  host::win(GetFileInformationByHandleEx(handle, FileIdInfo, &id, static_cast<DWORD>(sizeof(id))),
            "read exact held inert file identity");
  return id;
}

static void no_application_marker(HANDLE pipe, HANDLE child_process, const char* stage) {
  DWORD available = 0;
  host::win(PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr),
            "read bounded inert marker count without waiting");
  host::need(available == 0 && WaitForSingleObject(child_process, 0) == WAIT_TIMEOUT, stage);
}

static void child() {
  const HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  host::need(out && out != INVALID_HANDLE_VALUE && GetFileType(out) == FILE_TYPE_PIPE,
             "inert marker role requires its anonymous pipe");
  DWORD count = 0;
  host::win(WriteFile(out, &marker, 1, &count, nullptr), "write the only inert application byte");
  host::need(count == 1, "exact inert marker write");
}

static void controller() {
  const auto account = host::HostLease::current_user();
  io::absent(account.local_app_data(), L"chvm-windows-x64-m70-v2", true);
  const auto image = executable_path();
  const auto split = image.find_last_of(L'\\');
  host::need(split != std::wstring::npos && image.substr(split + 1) == L"harness.exe",
             "only the already staged fixed harness self image");
  const auto cwd = image.substr(0, split);
  host::Handle parent(CreateFileW(cwd.c_str(), host::read_directory, host::hold_directory, nullptr,
      OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  host::need(parent.value && parent.value != INVALID_HANDLE_VALUE, "hold exact inert PE parent", GetLastError());
  host::check_handle(parent.value, true);
  host::Handle expected(io::opened(parent.value, L"harness.exe", host::nt_open,
                                   io::file_reader, false, FILE_SHARE_READ));
  host::check_handle(expected.value, false);
  BY_HANDLE_FILE_INFORMATION links{};
  host::win(GetFileInformationByHandle(expected.value, &links), "count inert PE file links");
  const auto expected_id = file_id(expected.value);
  host::need(links.nNumberOfLinks == 1 && !host::identical(file_id(parent.value), expected_id),
             "one distinct direct fixed inert PE");

  // Exact object comparison for the handles delivered by the create event,
  // not a PID lookup. Resolve the fixed documented API on stock Windows.
  using EqualObject = BOOL (WINAPI *)(HANDLE, HANDLE);
  const auto proc = GetProcAddress(GetModuleHandleW(L"KernelBase.dll"), "CompareObjectHandles");
  host::need(proc != nullptr, "stock kernel-object comparison API");
  EqualObject equal_object = nullptr;
  static_assert(sizeof(equal_object) == sizeof(proc));
  std::memcpy(&equal_object, &proc, sizeof(equal_object));

  SECURITY_ATTRIBUTES pipe_security{static_cast<DWORD>(sizeof(SECURITY_ATTRIBUTES)), nullptr, TRUE};
  host::Handle marker_read, marker_write, eof_input, eof_writer;
  host::win(CreatePipe(&marker_read.value, &marker_write.value, &pipe_security, 0), "create private inert marker pipe");
  host::win(SetHandleInformation(marker_read.value, HANDLE_FLAG_INHERIT, 0),
            "parent marker read end is not inheritable");
  host::win(CreatePipe(&eof_input.value, &eof_writer.value, &pipe_security, 0), "create fixed inert EOF input");
  host::win(CloseHandle(std::exchange(eof_writer.value, INVALID_HANDLE_VALUE)), "close inert input writer");
  std::array allow{eof_input.value, marker_write.value};
  held_active_fixture::Attributes attrs(allow.data(), allow.size());
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = static_cast<DWORD>(sizeof(startup));
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = eof_input.value;
  startup.StartupInfo.hStdOutput = marker_write.value;
  startup.StartupInfo.hStdError = marker_write.value;
  startup.lpAttributeList = attrs.value;
  auto command = quote(image) + L" " + child_role;
  PROCESS_INFORMATION created{};
  // Microsoft documents this initial event before user-mode execution.
  // Do not combine CREATE_SUSPENDED and depend on event delivery under it;
  // obtain a separate suspend count while the first debug event is pending.
  host::win(CreateProcessW(image.c_str(), command.data(), nullptr, nullptr, TRUE,
      DEBUG_ONLY_THIS_PROCESS | EXTENDED_STARTUPINFO_PRESENT, nullptr, cwd.c_str(), &startup.StartupInfo, &created),
      "create fixed inert self child for initial event");
  host::Handle child_process(created.hProcess), child_thread(created.hThread);
  try {
    host::win(CloseHandle(std::exchange(marker_write.value, INVALID_HANDLE_VALUE)),
              "child exclusively owns inert marker writer");
    DEBUG_EVENT event{};
    host::win(WaitForDebugEventEx(&event, wait_ms), "receive initial inert debug event before release");
    host::Handle event_image(event.dwDebugEventCode == CREATE_PROCESS_DEBUG_EVENT ?
        event.u.CreateProcessInfo.hFile : event.dwDebugEventCode == LOAD_DLL_DEBUG_EVENT ?
        event.u.LoadDll.hFile : INVALID_HANDLE_VALUE);
    host::need(event.dwDebugEventCode == CREATE_PROCESS_DEBUG_EVENT &&
               event.dwProcessId == created.dwProcessId && event.dwThreadId == created.dwThreadId,
               "first event belongs to the single new inert process and thread", event.dwDebugEventCode);
    host::need(equal_object(child_process.value, event.u.CreateProcessInfo.hProcess) &&
               equal_object(child_thread.value, event.u.CreateProcessInfo.hThread),
               "same original kernel process and thread from initial event");
    check_primary_identity(child_process.value, own_user());
    host::need(event_image.value && event_image.value != INVALID_HANDLE_VALUE, "initial event image handle present");
    host::check_handle(event_image.value, false);
    host::need(host::identical(expected_id, file_id(event_image.value)),
               "initial debug event holds the exact staged inert file ID");
    no_application_marker(marker_read.value, child_process.value, "no inert app code while initial event pending");

    // Only the fixed fixture thread, no context access. Do not continue
    // unless the explicit suspend counter was independently acquired.
    const DWORD prior = SuspendThread(child_thread.value);
    host::need(prior == 0, "independent suspend count before initial event continuation", prior);
    host::win(CloseHandle(std::exchange(event_image.value, INVALID_HANDLE_VALUE)), "close documented debug file handle");
    host::win(ContinueDebugEvent(created.dwProcessId, created.dwThreadId, DBG_CONTINUE),
              "continue initial event only with independent inert suspend");
    host::win(DebugActiveProcessStop(created.dwProcessId), "detach from independently suspended inert process");
    BOOL debugged = TRUE;
    host::win(CheckRemoteDebuggerPresent(child_process.value, &debugged), "check inert detach status");
    host::need(!debugged && host::identical(expected_id, file_id(expected.value)),
               "detached from exact still-held inert image");
    no_application_marker(marker_read.value, child_process.value, "no inert app code after independent detach");

    // This is the *only* explicit release. Count 1 immediately before it
    // independently discriminates a paused from an already resumed thread.
    const DWORD released = ResumeThread(child_thread.value);
    host::need(released == 1, "detach preserved one independent suspend until explicit inert release", released);
    held_active_fixture::expect_exit(child_process.value, 0);
    std::array<char, 2> read{};
    DWORD count = 0;
    host::win(ReadFile(marker_read.value, read.data(), static_cast<DWORD>(read.size()), &count, nullptr),
              "read the one app marker only after explicit inert release");
    host::need(count == 1 && read[0] == marker, "exact single app marker after explicit inert release");
    const BOOL more = ReadFile(marker_read.value, read.data(), 1, &count, nullptr);
    const DWORD finished = GetLastError();
    host::need(!more && finished == ERROR_BROKEN_PIPE && count == 0, "exact inert marker pipe end");
  } catch (...) {
    // Only the handle this fixture created. Never continue/resume on a
    // failed branch, never attach to an existing process. If still under a
    // debug stop, default debugger-thread-exit kill remains enabled.
    TerminateProcess(child_process.value, 89);
    WaitForSingleObject(child_process.value, 2000);
    throw;
  }
}
}  // namespace inert_debug_detach_fixture
