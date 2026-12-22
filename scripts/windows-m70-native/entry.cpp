// Standalone candidate for native Windows x64. Not a packaged CLI entry.
#include "transaction.hpp"
#include "worker.hpp"

namespace {

struct NativeWorker {
  int install_m70(const chvm::m70_host::HostLease& host) {
    const auto pipe = GetStdHandle(STD_INPUT_HANDLE);
    DWORD flags = 0;
    chvm::m70_host::need(pipe && pipe != INVALID_HANDLE_VALUE &&
      GetFileType(pipe) == FILE_TYPE_PIPE && GetNamedPipeInfo(pipe, &flags, nullptr, nullptr, nullptr) &&
      (flags & PIPE_TYPE_MESSAGE) == 0, "M70 uses only a fixed-byte inherited pipe");
    chvm::m70_native::install_transaction(host, [&](unsigned char* bytes, DWORD wanted) -> DWORD {
      DWORD seen = 0;
      if (ReadFile(pipe, bytes, wanted, &seen, nullptr)) return seen;
      const auto error = GetLastError();
      if (error == ERROR_BROKEN_PIPE) return 0;
      throw chvm::m70_host::Failure{"read fixed M70 transport", error};
    });
    return 0;
  }

  int locate_m70(const chvm::m70_host::HostLease& host) {
    chvm::m70_native::locate_transaction(host);
    return 0;
  }
};

}  // namespace

int wmain(int argc, wchar_t** argv) {
  try {
    NativeWorker worker;
    return chvm::m70_helper::dispatch(argc, argv, worker);
  } catch (...) {
    // No identity, filesystem path, or archive data crosses this boundary.
    return 65;
  }
}
