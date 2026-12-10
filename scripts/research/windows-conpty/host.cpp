// Research-only host. It runs one known Node executable and one exact package entry.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <iostream>
#include <string>
#include <thread>

static bool valid_path(const std::wstring& value) {
  return value.size() >= 4 && value[1] == L':' && value[2] == L'\\' &&
    value.back() != L'\\' && value.find_first_of(L"\"\r\n") == std::wstring::npos;
}

int wmain(int argc, wchar_t** argv) {
  if (argc != 3 || !valid_path(argv[1]) || !valid_path(argv[2])) return 2;
  HANDLE inputRead = nullptr, inputWrite = nullptr;
  HANDLE outputRead = nullptr, outputWrite = nullptr;
  if (!CreatePipe(&inputRead, &inputWrite, nullptr, 0) ||
      !CreatePipe(&outputRead, &outputWrite, nullptr, 0)) return 3;
  HPCON con = nullptr;
  if (FAILED(CreatePseudoConsole({160, 40}, inputRead, outputWrite, 0, &con))) return 3;
  CloseHandle(inputRead);
  CloseHandle(outputWrite);

  std::string output;
  bool bad_read = false;
  std::thread drain([&] {
    char chunk[1024];
    DWORD read = 0;
    for (;;) {
      if (!ReadFile(outputRead, chunk, static_cast<DWORD>(sizeof(chunk)), &read, nullptr)) {
        const auto error = GetLastError();
        if (error != ERROR_BROKEN_PIPE && error != ERROR_NO_DATA) bad_read = true;
        break;
      }
      if (!read) break;
      if (output.size() + read <= 8192) output.append(chunk, read);
      else bad_read = true;
    }
  });

  STARTUPINFOEXW si{};
  si.StartupInfo.cb = static_cast<DWORD>(sizeof(si));
  // Ask the new console to assign its own standard handles, not the
  // redirected handles of this test host. The three fields remain null.
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  SIZE_T bytes = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
  si.lpAttributeList = static_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(
    HeapAlloc(GetProcessHeap(), 0, bytes));
  bool list_ready = si.lpAttributeList &&
    InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes);
  PROCESS_INFORMATION pi{};
  DWORD result = 5;
  if (list_ready && UpdateProcThreadAttribute(si.lpAttributeList, 0,
      PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, con, sizeof(con), nullptr, nullptr)) {
    std::wstring line = L"\"" + std::wstring(argv[1]) + L"\" \"" + argv[2] + L"\"";
    if (CreateProcessW(argv[1], line.data(), nullptr, nullptr, FALSE,
        EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr, &si.StartupInfo, &pi)) {
      CloseHandle(pi.hThread);
      if (WaitForSingleObject(pi.hProcess, 4500) != WAIT_OBJECT_0) {
        TerminateProcess(pi.hProcess, 120);
        WaitForSingleObject(pi.hProcess, 1000);
        result = 6;
      } else {
        DWORD code = 1;
        if (GetExitCodeProcess(pi.hProcess, &code)) result = code == 0 ? 0 : 7;
      }
      CloseHandle(pi.hProcess);
    }
  }
  if (list_ready) DeleteProcThreadAttributeList(si.lpAttributeList);
  if (si.lpAttributeList) HeapFree(GetProcessHeap(), 0, si.lpAttributeList);
  ClosePseudoConsole(con);
  CloseHandle(inputWrite);
  drain.join();
  CloseHandle(outputRead);
  if (bad_read) return 8;
  std::cout.write(output.data(), static_cast<std::streamsize>(output.size()));
  return static_cast<int>(result);
}
