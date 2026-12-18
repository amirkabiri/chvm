#pragma once

// This friend exists only in the generated scratch copy. Ordinary Stage
// cannot call it or expose its handles. No caller-supplied path is used.
namespace chvm::m70_synthetic_native {
struct InertPostOrder {
  static void dispose(Handle& held, HANDLE parent, const std::wstring& fixed_name,
                      PSID user, const FILE_ID_INFO& parent_id, bool directory) {
    (void)m70_synthetic_io::admitted(held.value, user, parent_id, directory);
    if (directory)
      need(scan_held_directory(held.value, 0, [](std::wstring_view, bool) { return false; }),
           "synthetic held directory is empty before disposition");
    FILE_DISPOSITION_INFO disposition{TRUE};
    win(SetFileInformationByHandle(held.value, FileDispositionInfo, &disposition,
                                   static_cast<DWORD>(sizeof(disposition))),
        "mark exactly one already-held synthetic object for disposition");
    win(CloseHandle(std::exchange(held.value, INVALID_HANDLE_VALUE)),
        "close exact synthetic disposition handle");
    m70_synthetic_io::absent(parent, fixed_name, directory);
  }

  static void remove(Stage& tree, Handle& payload, HANDLE wrapper, PSID user,
                     const FILE_ID_INFO& wrapper_id, bool interrupt) {
    static_assert(inventory::kFiles.front().parent == inventory::Parent::root);
    need(tree.complete() && tree.readback_ == ReadbackAccess::removal_preflight &&
         tree.root_ == payload.value, "only a completely qualified inert removal tree");
    for (std::size_t i = 0; i < inventory::kFiles.size(); ++i) {
      const auto& spec = inventory::kFiles[i];
      auto parent = tree.root_;
      auto parent_id = tree.root_id_;
      if (spec.parent != inventory::Parent::root) {
        const auto found = std::find(tree.kParents.begin(), tree.kParents.end(), spec.parent);
        need(found != tree.kParents.end(), "synthetic ordinal has a fixed admitted parent");
        const auto group = static_cast<std::size_t>(found - tree.kParents.begin());
        parent = tree.parents_[group]->value;
        parent_id = tree.parent_ids_[group];
      }
      dispose(*tree.held_members_[i], parent, fixed_leaf(spec.leaf), user, parent_id, false);
      if (interrupt && i == 0) ExitProcess(0);  // OS closes remaining held handles.
    }
    for (std::size_t i = 0; i < tree.kParents.size(); ++i) {
      dispose(*tree.parents_[i], tree.root_, fixed_leaf(inventory::directory_name(tree.kParents[i])),
              user, tree.root_id_, true);
    }
    dispose(payload, wrapper, payload_root, user, wrapper_id, true);
  }
};
}  // namespace chvm::m70_synthetic_native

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

static void erase(const host::HostLease& h, bool interrupt) {
  host::Handle store(hw::open_store(h, false));
  const auto store_id = io::admitted(store.value, h.owner(), h.local_app_data_id(), true, true);
  host::Handle lease(hw::take_lease(store.value, h.owner(), store_id, false));
  std::array<hw::Slot, hw::slots.size()> state{};
  for (std::size_t i = 0; i < state.size(); ++i)
    hw::examine_slot(state[i], store.value, store_id, h.owner(), hw::slots[i]);
  const auto index = hw::retirement::select(hw::retirement::Operation::inspect_retired,
                                         state[0].state(), state[1].state());
  // Only the first slot exists in this synthetic lane; do not reuse any
  // existing or alternate slot, even if otherwise valid by worker policy.
  host::need(index && *index == 0, "full inert disposition requires its one retired slot");
  const auto& chosen = state[0];
  auto* const wrapper = chosen.wrapper.value;
  host::Handle tombstone(io::opened(wrapper, io::retired_receipt_leaf, host::nt_open,
                                    io::file_reader | DELETE, false, FILE_SHARE_READ));
  const auto before = io::admitted(tombstone.value, h.owner(), chosen.id, false);
  host::need(host::identical(before, chosen.retired_id), "inert disposition retains original tombstone");
  hw::qualify_wrapper(wrapper, chosen.id, h.owner(), io::retired_receipt_leaf);
  host::Handle payload(io::opened(wrapper, hw::payload_root, host::nt_open,
                                  host::read_directory | DELETE, true, FILE_SHARE_READ));
  const auto payload_id = io::admitted(payload.value, h.owner(), chosen.id, true);
  hw::Stage tree(payload.value, payload_id, h.owner(), false, hw::ReadbackAccess::removal_preflight);
  // A partial tree fails here before any mutation, even after restart.
  tree.rehash_existing();
  tree.qualify_tree();
  const auto record = hw::make_record(store_id, chosen.id, tree);
  host::need(record.starts_with("chvm-held-retirement-ci-only-v1:") &&
             hw::read_exact(tombstone.value, record.size()) == record,
             "inert disposition only admits original complete synthetic ledger");
  hw::qualify_wrapper(wrapper, chosen.id, h.owner(), io::retired_receipt_leaf);

  hw::InertPostOrder::remove(tree, payload, wrapper, h.owner(), chosen.id, interrupt);
  host::need(!interrupt, "interrupted worker must not reach tombstone");
  // Payload absence was checked by the original held wrapper. Now require
  // that the only remaining entry is the exact still-held tombstone.
  host::need(hw::scan_held_directory(wrapper, 1, [](std::wstring_view name, bool directory) {
    return !directory && name == io::retired_receipt_leaf;
  }), "only original synthetic tombstone remains before final disposition");
  host::need(host::identical(before, io::admitted(tombstone.value, h.owner(), chosen.id, false)) &&
             hw::read_exact(tombstone.value, record.size()) == record,
             "exact original tombstone still held at final disposition");
  hw::InertPostOrder::dispose(tombstone, wrapper, io::retired_receipt_leaf, h.owner(), chosen.id, false);
  // Intentionally leave the empty test wrapper. No production reinstall or
  // durable cleanup semantics are inferred from the wrapper's existence.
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
    case Phase::erase: erase(h, false); break;
    case Phase::interrupt:
      erase(h, true);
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
      retire::refuse(open_failure, [&] { erase(h, false); }, io::name_missing);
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
