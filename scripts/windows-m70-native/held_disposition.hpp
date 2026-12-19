#pragma once
#include "transaction.hpp"

namespace chvm::m70_native {

// Unbound research implementation only. No command may route here.
// Verified handles stay held through post-order disposition. After any
// partial deletion the original tombstone continues to refuse cold reuse.
struct HeldPostOrder {
  static void dispose(Handle& held, HANDLE parent, const std::wstring& fixed_name,
                      PSID user, const FILE_ID_INFO& parent_id, bool directory) {
    (void)m70_io::admitted(held.value, user, parent_id, directory);
    if (directory)
      need(scan_held_directory(held.value, 0, [](std::wstring_view, bool) { return false; }),
           "M70 held directory is empty before disposition");
    FILE_DISPOSITION_INFO disposition{TRUE};
    win(SetFileInformationByHandle(held.value, FileDispositionInfo, &disposition,
                                   static_cast<DWORD>(sizeof(disposition))),
        "mark exactly one already-held M70 object for disposition");
    win(CloseHandle(std::exchange(held.value, INVALID_HANDLE_VALUE)),
        "close exact M70 disposition handle");
    m70_io::absent(parent, fixed_name, directory);
  }

  template<class AfterFirstMember>
  static void remove(Stage& tree, Handle& payload, HANDLE wrapper, PSID user,
                     const FILE_ID_INFO& wrapper_id, AfterFirstMember&& after_first_member) {
    static_assert(inventory::kFiles.front().parent == inventory::Parent::root);
    need(tree.complete() && tree.readback_ == ReadbackAccess::removal_preflight &&
         tree.root_ == payload.value, "only a completely qualified M70 removal tree");
    for (std::size_t i = 0; i < inventory::kFiles.size(); ++i) {
      const auto& spec = inventory::kFiles[i];
      auto parent = tree.root_;
      auto parent_id = tree.root_id_;
      if (spec.parent != inventory::Parent::root) {
        const auto found = std::find(tree.kParents.begin(), tree.kParents.end(), spec.parent);
        need(found != tree.kParents.end(), "M70 ordinal has a fixed admitted parent");
        const auto group = static_cast<std::size_t>(found - tree.kParents.begin());
        parent = tree.parents_[group]->value;
        parent_id = tree.parent_ids_[group];
      }
      dispose(*tree.held_members_[i], parent, fixed_leaf(spec.leaf), user, parent_id, false);
      if (i == 0) after_first_member();
    }
    for (std::size_t i = 0; i < tree.kParents.size(); ++i) {
      dispose(*tree.parents_[i], tree.root_, fixed_leaf(inventory::directory_name(tree.kParents[i])),
              user, tree.root_id_, true);
    }
    dispose(payload, wrapper, payload_root, user, wrapper_id, true);
  }
};

template<class AfterFirstMember>
static void remove_retired_tree_impl(const m70_host::HostLease& h,
                                     AfterFirstMember&& after_first_member) {
  m70_host::Handle store(open_store(h, false));
  const auto store_id = m70_io::admitted(store.value, h.owner(), h.local_app_data_id(), true, true);
  m70_host::Handle lease(take_lease(store.value, h.owner(), store_id, false));
  std::array<Slot, slots.size()> state{};
  for (std::size_t i = 0; i < state.size(); ++i)
    examine_slot(state[i], store.value, store_id, h.owner(), slots[i]);
  const auto index = retirement::select(retirement::Operation::inspect_retired,
                                         state[0].state(), state[1].state());
  // Keep the proven first-slot-only scope. Do not consume an alternate
  // attempt, even if it was retired and is eligible for read-only inspection.
  m70_host::need(index && *index == 0, "held M70 disposition requires the first retired slot");
  const auto& chosen = state[0];
  auto* const wrapper = chosen.wrapper.value;
  m70_host::Handle tombstone(m70_io::opened(wrapper, m70_io::retired_receipt_leaf, m70_host::nt_open,
                                    m70_io::file_reader | DELETE, false, FILE_SHARE_READ));
  const auto before = m70_io::admitted(tombstone.value, h.owner(), chosen.id, false);
  m70_host::need(m70_host::identical(before, chosen.retired_id), "M70 disposition retains original tombstone");
  qualify_wrapper(wrapper, chosen.id, h.owner(), m70_io::retired_receipt_leaf);
  m70_host::Handle payload(m70_io::opened(wrapper, payload_root, m70_host::nt_open,
                                  m70_host::read_directory | DELETE, true, FILE_SHARE_READ));
  const auto payload_id = m70_io::admitted(payload.value, h.owner(), chosen.id, true);
  Stage tree(payload.value, payload_id, h.owner(), false, ReadbackAccess::removal_preflight);
  // A partial tree fails here before any mutation, even after restart.
  tree.rehash_existing();
  tree.qualify_tree();
  const auto record = make_record(store_id, chosen.id, tree);
  m70_host::need(read_exact(tombstone.value, record.size()) == record,
                 "M70 disposition requires the exact original complete receipt");
  qualify_wrapper(wrapper, chosen.id, h.owner(), m70_io::retired_receipt_leaf);

  HeldPostOrder::remove(tree, payload, wrapper, h.owner(), chosen.id,
                        std::forward<AfterFirstMember>(after_first_member));
  // Payload absence was checked by the original held wrapper. Now require
  // that the only remaining entry is the exact still-held tombstone.
  m70_host::need(scan_held_directory(wrapper, 1, [](std::wstring_view name, bool directory) {
    return !directory && name == m70_io::retired_receipt_leaf;
  }), "only original M70 tombstone remains before final disposition");
  m70_host::need(m70_host::identical(before, m70_io::admitted(tombstone.value, h.owner(), chosen.id, false)) &&
             read_exact(tombstone.value, record.size()) == record,
             "exact original tombstone still held at final disposition");
  HeldPostOrder::dispose(tombstone, wrapper, m70_io::retired_receipt_leaf, h.owner(), chosen.id, false);
  // Intentionally leave the empty held wrapper. No production reinstall or
  // durable cleanup semantics are inferred from the wrapper's existence.
}

[[maybe_unused]] static void remove_retired_transaction(const m70_host::HostLease& h) {
  remove_retired_tree_impl(h, []() noexcept {});
}

}  // namespace chvm::m70_native
