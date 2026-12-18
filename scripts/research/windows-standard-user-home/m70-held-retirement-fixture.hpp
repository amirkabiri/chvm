#pragma once

// The only transaction.hpp in the fixture include path is the generated
// sandboxed inventory/namespace copy. Worker bodies and host admission match
// the unbound source; no product command or production root is opened.
#include <transaction.hpp>

namespace held_retirement_fixture {
namespace hw = chvm::m70_synthetic_native;
namespace io = chvm::m70_synthetic_io;
namespace host = chvm::m70_synthetic_host;

static_assert(std::wstring_view(hw::store_leaf) == L"chvm-held-retirement-ci-only-v1");
static_assert(hw::inventory::kFiles.size() == 74);
static_assert(hw::inventory::kFiles[0].leaf == "synthetic-00.bin");

enum class Phase { none, prepare, controls, retire, cold, disputed };
static Phase parse(std::wstring_view value) {
  if (value == L"--m70-held-test-prepare") return Phase::prepare;
  if (value == L"--m70-held-test-controls") return Phase::controls;
  if (value == L"--m70-held-test-retire") return Phase::retire;
  if (value == L"--m70-held-test-cold") return Phase::cold;
  if (value == L"--m70-held-test-disputed") return Phase::disputed;
  return Phase::none;
}

static void install(const host::HostLease& h, bool forbidden = false) {
  constexpr std::size_t size = 8 + 2 * hw::inventory::kFiles.size();
  std::array<unsigned char, size> data{'I', 'N', 'E', 'R', 'T', '0', '0', '1'};
  for (std::size_t i = 0; i < hw::inventory::kFiles.size(); ++i) {
    data[8 + 2 * i] = 0xA7;
    data[9 + 2 * i] = static_cast<unsigned char>(i);
  }
  std::size_t consumed = 0;
  hw::install_transaction(h, [&](unsigned char* to, DWORD ask) -> DWORD {
    host::need(!forbidden, "refused fixture install must not consume bytes");
    const auto count = (std::min)(static_cast<std::size_t>(ask), data.size() - consumed);
    std::memcpy(to, data.data() + consumed, count);
    consumed += count;
    return static_cast<DWORD>(count);
  });
  host::need(consumed == data.size(), "fixture consumed the exact inert spool");
}

template<class F>
static void refuse(const char* expected_stage, F&& op, DWORD expected_code = 0) {
  bool exact = false;
  try {
    op();
  } catch (const host::Failure& e) {
    if (std::string_view(e.stage) != expected_stage || e.code != expected_code) throw;
    exact = true;
  }
  host::need(exact, "fixed expected fixture refusal did not occur");
}

struct Wrapper {
  const host::HostLease& h;
  host::Handle store;
  const FILE_ID_INFO store_id;
  host::Handle wrapper;
  const FILE_ID_INFO wrapper_id;

  explicit Wrapper(const host::HostLease& lease, bool writing = false)
      : h(lease), store(hw::open_store(h, false)),
        store_id(io::admitted(store.value, h.owner(), h.local_app_data_id(), true, true)),
        wrapper(io::opened(store.value, hw::slots[0], host::nt_open,
                           writing ? io::directory_data : host::read_directory, true)),
        wrapper_id(io::admitted(wrapper.value, h.owner(), store_id, true)) {
    io::absent(store.value, hw::slots[1], true);
  }
};

struct Record {
  FILE_ID_INFO wrapper;
  FILE_ID_INFO receipt;
  std::string bytes;
};
static Record observe(const Wrapper& w, const wchar_t* receipt_leaf, std::size_t bytes) {
  host::Handle record(io::opened(w.wrapper.value, receipt_leaf, host::nt_open,
                                  io::file_reader, false, FILE_SHARE_READ));
  return {w.wrapper_id, io::admitted(record.value, w.h.owner(), w.wrapper_id, false),
          hw::read_exact(record.value, bytes)};
}
static Record witness(const host::HostLease& h, bool retired) {
  Wrapper w(h);
  const auto receipt_leaf = retired ? io::retired_receipt_leaf : io::final_receipt_leaf;
  const auto absent = retired ? io::final_receipt_leaf : io::retired_receipt_leaf;
  io::absent(w.wrapper.value, absent, false);
  hw::qualify_wrapper(w.wrapper.value, w.wrapper_id, h.owner(), receipt_leaf);
  host::Handle payload(io::opened(w.wrapper.value, hw::payload_root, host::nt_open,
                                  host::read_directory, true));
  const auto payload_id = io::admitted(payload.value, h.owner(), w.wrapper_id, true);
  hw::Stage tree(payload.value, payload_id, h.owner(), false);
  tree.rehash_existing();
  tree.qualify_tree();
  const auto expected = hw::make_record(w.store_id, w.wrapper_id, tree);
  const auto record = observe(w, receipt_leaf, expected.size());
  host::need(record.bytes == expected && record.bytes.starts_with("chvm-held-retirement-ci-only-v1:"),
             "fixture receipt binds complete synthetic inventory only");
  return record;
}
static void unchanged(const Record& before, const Record& after) {
  host::need(host::identical(before.wrapper, after.wrapper) &&
            host::identical(before.receipt, after.receipt) && before.bytes == after.bytes,
            "fixture preserves wrapper, receipt object and exact tree bytes");
}

static void run(Phase phase) {
  const auto h = host::HostLease::current_user();
  // Native capability acquisition also checks this is the unimpersonated
  // standard user; see the independent parent account/token verifier.
  io::absent(h.local_app_data(), L"chvm-windows-x64-m70-v2", true);
  constexpr DWORD share_conflict = 0xC0000043;
  constexpr const char* acquire = "open fixed leaf through held transaction directory";
  constexpr const char* locate = "only one explicitly ready M70 attempt may be visible";
  constexpr const char* not_install = "installed, retired or disputed M70 state cannot be reused for install";
  constexpr const char* not_retire = "retirement requires one undisputed ready M70 slot";
  constexpr const char* not_clean = "cleanup preflight requires one undisputed retired M70 slot";
  switch (phase) {
    case Phase::prepare:
      io::absent(h.local_app_data(), hw::store_leaf, true);
      install(h);
      (void)witness(h, false);
      break;
    case Phase::controls: {
      hw::locate_transaction(h);
      const auto before = witness(h, false);
      // Occupied lease means lookup cannot classify or return a ready result.
      {
        Wrapper w(h);
        host::Handle occupied(hw::take_lease(w.store.value, h.owner(), w.store_id, false));
        refuse(acquire, [&] { hw::locate_transaction(h); }, share_conflict);
      }
      // This ordinary read hold prevents DELETE access to the exact receipt.
      // It does not create, modify, or exchange either receipt.
      {
        Wrapper w(h);
        host::Handle busy(io::opened(w.wrapper.value, io::final_receipt_leaf, host::nt_open,
                                     io::file_reader, false, FILE_SHARE_READ));
        refuse(acquire, [&] { hw::retire_transaction(h); }, share_conflict);
      }
      unchanged(before, witness(h, false));
      hw::locate_transaction(h);
      break;
    }
    case Phase::retire: {
      const auto before = witness(h, false);
      hw::retire_transaction(h);
      unchanged(before, witness(h, true));
      break;
    }
    case Phase::cold: {
      const auto before = witness(h, true);
      hw::verify_retired_cleanup_preflight(h);
      refuse(locate, [&] { hw::locate_transaction(h); });
      refuse(not_install, [&] { install(h, true); });
      refuse(not_retire, [&] { hw::retire_transaction(h); });
      unchanged(before, witness(h, true));
      break;
    }
    case Phase::disputed: {
      const auto before = witness(h, true);
      Record ready_evidence{};
      {
        Wrapper w(h, true);
        // Synthetic accidental ready-name collision: deliberately make its
        // bytes identical, but it is no longer the original receipt object.
        host::Handle unexpected(io::opened(w.wrapper.value, io::final_receipt_leaf,
                                          io::nt_create, io::file_writer, false, FILE_SHARE_READ));
        DWORD count = 0;
        const auto bytes = static_cast<DWORD>(before.bytes.size());
        host::win(WriteFile(unexpected.value, before.bytes.data(), bytes, &count, nullptr),
                  "write fixed synthetic duplicate ready evidence");
        host::need(count == bytes, "exact synthetic duplicate ready evidence");
        host::win(FlushFileBuffers(unexpected.value), "flush fixed synthetic duplicate ready evidence");
        ready_evidence = {w.wrapper_id, io::admitted(unexpected.value, h.owner(), w.wrapper_id, false),
                          hw::read_exact(unexpected.value, before.bytes.size())};
        host::need(!host::identical(before.receipt, ready_evidence.receipt),
                   "synthetic ready collision has a different identity");
      }
      refuse(locate, [&] { hw::locate_transaction(h); });
      refuse(not_install, [&] { install(h, true); });
      refuse(not_retire, [&] { hw::retire_transaction(h); });
      refuse(not_clean, [&] { hw::verify_retired_cleanup_preflight(h); });
      Wrapper w(h);
      unchanged(ready_evidence, observe(w, io::final_receipt_leaf, before.bytes.size()));
      unchanged(before, observe(w, io::retired_receipt_leaf, before.bytes.size()));
      break;
    }
    default:
      host::need(false, "only fixed fixture phase may run");
  }
  io::absent(h.local_app_data(), L"chvm-windows-x64-m70-v2", true);
}

}  // namespace held_retirement_fixture
