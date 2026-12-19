#pragma once
#include "transaction.hpp"

namespace chvm::m70_native {

// Readiness and custody only; never a launch permit. There is no caller,
// process creation, command string, or dispatch binding in this header.
inline constexpr auto managed_image_ordinal = []() constexpr -> std::optional<std::size_t> {
  std::optional<std::size_t> match;
  for (std::size_t i = 0; i < inventory::kFiles.size(); ++i) {
    const auto& row = inventory::kFiles[i];
    if (row.leaf != "chrome.exe") continue;
    if (match || row.parent != inventory::Parent::root) return std::nullopt;
    match = i;
  }
  return match;
}();
static_assert(managed_image_ordinal.has_value(), "one exact root-level reviewed image");

class ManagedLaunchReady final {
 public:
  ManagedLaunchReady()
      : host_(m70_host::HostLease::current_user()), user_(host_.owner()),
        store_(open_store(host_, false)),
        store_id_(m70_io::admitted(store_.value, user_, host_.local_app_data_id(), true, true)),
        lease_(take_lease(store_.value, user_, store_id_, false)),
        lease_id_(m70_io::admitted(lease_.value, user_, store_id_, false)),
        selected_(first_ready(store_.value, store_id_, user_, slots_)),
        ready_(m70_io::opened(selected_.wrapper.value, m70_io::final_receipt_leaf, nt_open,
                              m70_io::file_reader, false, FILE_SHARE_READ)),
        ready_id_(m70_io::admitted(ready_.value, user_, selected_.id, false)),
        payload_(open_payload(selected_, ready_id_, user_)),
        payload_id_(m70_io::admitted(payload_.value, user_, selected_.id, true)),
        tree_(payload_.value, payload_id_, user_, false) {
    tree_.rehash_existing();
    tree_.qualify_tree();
    receipt_ = make_record(store_id_, selected_.id, tree_);
    require_ready_unchanged();
    image_id_ = m70_io::admitted(image_handle(), user_, payload_id_, false);
  }

  void require_ready_unchanged() {
    need(m70_host::identical(store_id_, m70_io::admitted(store_.value, user_, store_id_, true, true)) &&
         m70_host::identical(lease_id_, m70_io::admitted(lease_.value, user_, store_id_, false)) &&
         m70_host::identical(ready_id_, m70_io::admitted(ready_.value, user_, selected_.id, false)) &&
         read_exact(ready_.value, receipt_.size()) == receipt_, "same exact held ready and lease evidence");
    m70_io::absent(store_.value, slots[1], true);
    qualify_wrapper(selected_.wrapper.value, selected_.id, user_);
    tree_.qualify_tree();
  }

  // The future OS launch adapter may derive its fixed image candidate only
  // from this original held member. It cannot select a different executable.
  HANDLE image_handle() const { return tree_.held_members_[*managed_image_ordinal]->value; }

  // Safety precondition on the future caller: the object comes from the OS
  // creation witness for its exact suspended process/thread, not a pathname
  // reopened by the supervisor. A matching object alone is not permission
  // to resume. No debugger or process API is invoked here.
  void verify_os_image_object(std::unique_ptr<Handle> os_image) {
    need(!os_image_ && os_image && os_image->value && os_image->value != INVALID_HANDLE_VALUE,
         "require one fixed OS-supplied image object");
    require_ready_unchanged();
    need(m70_host::identical(image_id_, m70_io::admitted(os_image->value, user_, payload_id_, false)),
         "OS image object is the exact receipt-bound reviewed member");
    auto measured = measure_opened(std::move(os_image), payload_id_, user_,
                                    inventory::kFiles[*managed_image_ordinal]);
    need(m70_host::identical(image_id_, measured.identity), "verified image identity remained held");
    os_image_ = std::move(measured.held);
  }

  // Future supervisor may reserve exactly one fresh protected profile
  // outside the archive's immutable payload. No override, adoption, repair,
  // deletion or retry on a name collision. Never launched by this source.
  void reserve_fresh_profile() {
    need(profile_.value == INVALID_HANDLE_VALUE, "one fresh M70 launch profile only");
    require_ready_unchanged();
    std::array<unsigned char, 16> bytes{};
    need(BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()),
                         BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0, "generate private M70 profile nonce");
    std::wstring fixed_name = L"launch-profile-";
    constexpr wchar_t hex[] = L"0123456789abcdef";
    for (const auto value : bytes) { fixed_name += hex[value >> 4]; fixed_name += hex[value & 15]; }
    profile_.value = m70_io::opened(store_.value, fixed_name, nt_create, m70_io::directory_data, true);
    profile_id_ = m70_io::admitted(profile_.value, user_, store_id_, true);
    need(scan_held_directory(profile_.value, 0, [](std::wstring_view, bool) { return false; }),
         "new protected M70 launch profile must be empty");
  }

  HANDLE profile_handle() const {
    need(profile_.value && profile_.value != INVALID_HANDLE_VALUE &&
         m70_host::identical(profile_id_, m70_io::admitted(profile_.value, user_, store_id_, true)),
         "the exact fresh profile object remains held");
    return profile_.value;
  }

 private:
  static Slot& first_ready(HANDLE root, const FILE_ID_INFO& root_id, PSID user,
                           std::array<Slot, slots.size()>& observations) {
    for (std::size_t i = 0; i < observations.size(); ++i)
      examine_slot(observations[i], root, root_id, user, slots[i]);
    const auto choice = retirement::select(retirement::Operation::locate_or_retire,
                                            observations[0].state(), observations[1].state());
    need(choice && *choice == 0, "one undisputed first ready attempt for M70 launch preparation");
    return observations[0];
  }

  static HANDLE open_payload(const Slot& chosen, const FILE_ID_INFO& ready_id, PSID user) {
    need(m70_host::identical(chosen.receipt_id, ready_id), "original ready receipt before payload read");
    qualify_wrapper(chosen.wrapper.value, chosen.id, user);
    return m70_io::opened(chosen.wrapper.value, payload_root, nt_open, read_directory, true);
  }

  // Token storage and all original LocalAppData ancestors outlive every
  // descendant handle; do not construct from a caller's temporary lease.
  const m70_host::HostLease host_;
  PSID user_;
  Handle store_;
  FILE_ID_INFO store_id_;
  Handle lease_;
  FILE_ID_INFO lease_id_;
  std::array<Slot, slots.size()> slots_{};
  Slot& selected_;
  Handle ready_;
  FILE_ID_INFO ready_id_;
  Handle payload_;
  FILE_ID_INFO payload_id_;
  Stage tree_;
  std::string receipt_;
  FILE_ID_INFO image_id_{};
  std::unique_ptr<Handle> os_image_;
  Handle profile_;
  FILE_ID_INFO profile_id_{};
};

}  // namespace chvm::m70_native
