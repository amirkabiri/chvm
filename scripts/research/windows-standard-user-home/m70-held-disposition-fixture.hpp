#pragma once

// Compile the same held disposition source against only generated inert
// namespace, inventory and receipt inputs. Never include the product header.
#include <held_disposition.hpp>

namespace held_disposition_fixture {
namespace retire = held_retirement_fixture;
namespace hw = chvm::m70_synthetic_native;
namespace io = chvm::m70_synthetic_io;
namespace host = chvm::m70_synthetic_host;

enum class Phase { none, erase, empty, interrupt, cold_partial };
static Phase parse(std::wstring_view arg) {
  if (arg == L"--m70-held-test-erase") return Phase::erase;
  if (arg == L"--m70-held-test-empty") return Phase::empty;
  if (arg == L"--m70-held-test-interrupt") return Phase::interrupt;
  if (arg == L"--m70-held-test-cold-partial") return Phase::cold_partial;
  return Phase::none;
}

struct PartialWitness {
  retire::Record record;
  std::array<FILE_ID_INFO, hw::inventory::kFiles.size() - 1> files{};
  FILE_ID_INFO payload{};
  std::array<FILE_ID_INFO, 3> directories{};
};

static PartialWitness inspect_partial(const host::HostLease& h) {
  const retire::Wrapper w(h);
  host::Handle lease(hw::take_lease(w.store.value, h.owner(), w.store_id, false));
  hw::qualify_wrapper(w.wrapper.value, w.wrapper_id, h.owner(), io::retired_receipt_leaf);
  host::Handle tombstone(io::opened(w.wrapper.value, io::retired_receipt_leaf,
                                    host::nt_open, io::file_reader, false, FILE_SHARE_READ));
  LARGE_INTEGER bytes{};
  host::win(GetFileSizeEx(tombstone.value, &bytes), "size original inert tombstone");
  host::need(bytes.QuadPart > 0 && bytes.QuadPart < 256, "known bounded inert tombstone");
  PartialWitness out{};
  out.record = {w.wrapper_id, io::admitted(tombstone.value, h.owner(), w.wrapper_id, false),
                hw::read_exact(tombstone.value, static_cast<std::size_t>(bytes.QuadPart))};
  host::need(out.record.bytes.starts_with("chvm-held-retirement-ci-only-v1:"),
             "partial witness only observes synthetic tombstone");
  const auto payload = std::make_unique<host::Handle>(io::opened(w.wrapper.value, hw::payload_root,
                                              host::nt_open, host::read_directory, true));
  out.payload = io::admitted(payload->value, h.owner(), w.wrapper_id, true);
  const auto& specs = hw::inventory::kFiles;
  io::absent(payload->value, hw::fixed_leaf(specs.front().leaf), false);
  constexpr std::array groups{hw::inventory::Parent::mei_preload, hw::inventory::Parent::locales,
                              hw::inventory::Parent::swiftshader};
  std::array<std::unique_ptr<host::Handle>, groups.size()> group_handles;
  for (std::size_t i = 0; i < groups.size(); ++i) {
    group_handles[i] = std::make_unique<host::Handle>(io::opened(payload->value,
        hw::fixed_leaf(hw::inventory::directory_name(groups[i])), host::nt_open, host::read_directory, true));
    out.directories[i] = io::admitted(group_handles[i]->value, h.owner(), out.payload, true);
  }
  for (std::size_t i = 1; i < specs.size(); ++i) {
    const auto& spec = specs[i];
    auto parent = payload->value;
    auto parent_id = out.payload;
    if (spec.parent != hw::inventory::Parent::root) {
      const auto found = std::find(groups.begin(), groups.end(), spec.parent);
      host::need(found != groups.end(), "all surviving inert specs have fixed parents");
      const auto group = static_cast<std::size_t>(found - groups.begin());
      parent = group_handles[group]->value;
      parent_id = out.directories[group];
    }
    auto member = std::make_unique<host::Handle>(io::opened(parent, hw::fixed_leaf(spec.leaf),
          host::nt_open, io::file_reader, false, FILE_SHARE_READ));
    out.files[i - 1] = hw::measure_opened(std::move(member), parent_id, h.owner(), spec).identity;
  }
  return out;
}

static void run(Phase phase) {
  const auto h = host::HostLease::current_user();
  io::absent(h.local_app_data(), L"chvm-windows-x64-m70-v2", true);
  switch (phase) {
    case Phase::erase: hw::remove_retired_transaction(h); break;
    case Phase::interrupt:
      hw::remove_retired_tree_impl(h, [] { ExitProcess(0); });
      throw host::Failure{"inert interruption returned instead of exiting", 0};
    case Phase::empty: {
      const retire::Wrapper w(h);
      host::Handle lease(hw::take_lease(w.store.value, h.owner(), w.store_id, false));
      host::need(hw::scan_held_directory(w.wrapper.value, 0, [](std::wstring_view, bool) { return false; }),
                 "independent process sees empty synthetic wrapper and no tombstone");
      break;
    }
    case Phase::cold_partial: {
      const auto before = inspect_partial(h);
      constexpr const char* open_failure = "open fixed leaf through held transaction directory";
      retire::refuse(open_failure, [&] { hw::remove_retired_transaction(h); }, io::name_missing);
      retire::refuse(open_failure, [&] { hw::verify_retired_cleanup_preflight(h); }, io::name_missing);
      retire::refuse("only one explicitly ready M70 attempt may be visible",
                     [&] { hw::locate_transaction(h); });
      retire::refuse("installed, retired or disputed M70 state cannot be reused for install",
                     [&] { retire::install(h, true); });
      const auto after = inspect_partial(h);
      retire::unchanged(before.record, after.record);
      host::need(host::identical(before.payload, after.payload), "partial payload identity unchanged");
      for (std::size_t i = 0; i < before.directories.size(); ++i)
        host::need(host::identical(before.directories[i], after.directories[i]),
                   "partial synthetic parent identity unchanged");
      for (std::size_t i = 0; i < before.files.size(); ++i)
        host::need(host::identical(before.files[i], after.files[i]),
                   "all 73 surviving synthetic file identities and hashes unchanged");
      break;
    }
    default: throw host::Failure{"fixed held disposition phases only", 0};
  }
  io::absent(h.local_app_data(), L"chvm-windows-x64-m70-v2", true);
}
}  // namespace held_disposition_fixture
