// Standalone candidate for native Windows x64. Not a packaged CLI entry.
#include "held_disposition.hpp"
#include "launch_handoff.hpp"
#include "worker.hpp"

namespace {

#ifdef CHVM_M70_REMOVAL_FIXTURE
// Only the separately built research fixture accepts these no-write modes.
int removal_fixture(std::wstring_view verb) {
  namespace host_ns = chvm::m70_host;
  namespace txn = chvm::m70_native;
  namespace io = chvm::m70_io;
  constexpr DWORD sharing_violation = 0xC0000043;
  const auto host = host_ns::HostLease::current_user();
  if (verb == L"verify-m70-no-receipt") {
    try {
      txn::verify_removal_preflight(host);
    } catch (const host_ns::Failure& e) {
      return std::string_view(e.stage) == "removal preflight requires exactly one committed M70 slot" ? 0 : 66;
    }
    return 66;
  }
  txn::verify_removal_preflight(host);
  if (verb == L"verify-m70-removal-preflight") return 0;

  // Keep exactly one non-delete-sharing receipt handle, and release the
  // wrapper and store used to acquire it. This isolates the sharing refusal
  // to the receipt, not the root or lease. The fixture changes no bytes.
  {
    host_ns::Handle busy{INVALID_HANDLE_VALUE};
    {
      auto* user = host.owner();
      host_ns::Handle store(txn::open_store(host, false));
      const auto store_id = io::admitted(store.value, user, host.local_app_data_id(), true, true);
      host_ns::Handle lease(txn::take_lease(store.value, user, store_id, false));
      std::array<txn::Slot, txn::slots.size()> found{};
      for (std::size_t i = 0; i < found.size(); ++i)
        txn::examine_slot(found[i], store.value, store_id, user, txn::slots[i]);
      host_ns::need(found[0].committed != found[1].committed, "single M70 fixture receipt");
      const auto& selected = found[found[0].committed ? 0 : 1];
      busy.value = io::opened(selected.wrapper.value, io::final_receipt_leaf, host_ns::nt_open,
                              io::file_reader, false, FILE_SHARE_READ);
      host_ns::need(host_ns::identical(selected.receipt_id,
                         io::admitted(busy.value, user, selected.id, false)),
                    "fixture protects the exact committed M70 receipt");
    }
    bool refused = false;
    try {
      txn::verify_removal_preflight(host);
    } catch (const host_ns::Failure& e) {
      refused = e.code == sharing_violation &&
                std::string_view(e.stage) == "open fixed leaf through held transaction directory";
    }
    host_ns::need(refused, "preflight refuses busy M70 receipt");
  }
  txn::verify_removal_preflight(host);
  return 0;
}
#endif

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
#ifdef CHVM_M70_REMOVAL_FIXTURE
    if (argc == 2 && argv && argv[1]) {
      const std::wstring_view verb(argv[1]);
      if (verb == L"verify-m70-removal-preflight" || verb == L"verify-m70-busy-receipt" ||
          verb == L"verify-m70-no-receipt") return removal_fixture(verb);
    }
#endif
    NativeWorker worker;
    return chvm::m70_helper::dispatch(argc, argv, worker);
  } catch (...) {
    // No identity, filesystem path, or archive data crosses this boundary.
    return 65;
  }
}
