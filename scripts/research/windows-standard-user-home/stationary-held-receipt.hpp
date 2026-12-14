#pragma once

namespace stationary_receipt {
constexpr auto ready_wrapper = L"stationary-ready-inert";
constexpr auto incomplete_wrapper = L"stationary-incomplete-inert";
constexpr auto pending_leaf = L"stationary-pending.receipt";
constexpr auto duplicate_leaf = L"stationary-duplicate.receipt";
constexpr auto payload_name = L"stationary-data.txt";
constexpr m70_held_write::inventory::File fixed_payload{
    m70_held_write::inventory::Parent::root, "stationary-data.txt", 3,
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"};

static std::string id_text(const FILE_ID_INFO& id) {
  constexpr char hex[] = "0123456789abcdef";
  std::string out;
  for (int shift = 60; shift >= 0; shift -= 4)
    out.push_back(hex[(id.VolumeSerialNumber >> shift) & 15]);
  for (const unsigned char byte : id.FileId.Identifier) {
    out.push_back(hex[byte >> 4]);
    out.push_back(hex[byte & 15]);
  }
  return out;
}

static std::string record_for(const FILE_ID_INFO& wrapper, const FILE_ID_INFO& payload) {
  return "stationary-receipt-v1:" + id_text(wrapper) + ":" + id_text(payload) +
         ":" + std::string(fixed_payload.sha256) + "\n";
}

static std::string read_exact(HANDLE file, std::size_t bytes) {
  std::array<char, 256> data{};
  need(bytes > 0 && bytes < data.size(), "bounded stationary receipt or payload length");
  LARGE_INTEGER zero{};
  win(SetFilePointerEx(file, zero, nullptr, FILE_BEGIN), "read stationary evidence from beginning");
  DWORD count = 0;
  win(ReadFile(file, data.data(), static_cast<DWORD>(bytes + 1), &count, nullptr),
      "read exact stationary evidence from admitted file");
  need(count == bytes, "stationary evidence has expected length and no trailing bytes");
  return std::string(data.data(), count);
}

static std::unique_ptr<Handle> create_pending(HANDLE wrapper, const FILE_ID_INFO& wrapper_id,
                                              PSID user, bool duplicate, const std::string& record) {
  auto file = std::make_unique<Handle>(inert_tx::opened(
      wrapper, duplicate ? duplicate_leaf : pending_leaf, nt_create,
      inert_tx::file_writer, false, FILE_SHARE_READ));
  const auto before = inert_tx::admitted(file->value, user, wrapper_id, false);
  need(record.size() < 256, "fixed stationary record is bounded");
  DWORD count = 0;
  win(WriteFile(file->value, record.data(), static_cast<DWORD>(record.size()), &count, nullptr),
      "write pending receipt through exact held file");
  need(count == record.size(), "complete stationary receipt write");
  win(FlushFileBuffers(file->value), "flush stationary pending receipt");
  need(identical(before, inert_tx::admitted(file->value, user, wrapper_id, false)) &&
       read_exact(file->value, record.size()) == record, "same pending receipt object and exact bytes");
  return file;
}

struct Committed {
  FILE_ID_INFO wrapper;
  FILE_ID_INFO payload;
  FILE_ID_INFO receipt;
};

// Fixture lookup performs an independent reopen. An existing wrapper or
// pending leaf cannot turn into an install: only the fixed final receipt does.
static std::optional<Committed> lookup(HANDLE preview, const FILE_ID_INFO& preview_id,
                                       PSID user, bool ready) {
  Handle wrapper(inert_tx::opened(preview, ready ? ready_wrapper : incomplete_wrapper,
                                  nt_open, read_directory, true, shared));
  const auto wrapper_id = inert_tx::admitted(wrapper.value, user, preview_id, true);
  const auto opened_receipt = inert_tx::attempt(wrapper.value, inert_tx::final_receipt_leaf,
                                  nt_open, inert_tx::file_reader, false, shared);
  Handle receipt(opened_receipt.handle);
  if (opened_receipt.status < 0) {
    need(static_cast<DWORD>(opened_receipt.status) == inert_tx::name_missing,
         "only an absent stationary committed receipt means hidden",
         static_cast<DWORD>(opened_receipt.status));
    return std::nullopt;
  }
  const auto receipt_id = inert_tx::admitted(receipt.value, user, wrapper_id, false);
  Handle payload(inert_tx::opened(wrapper.value, payload_name, nt_open,
                                  inert_tx::file_reader, false, shared));
  const auto payload_id = inert_tx::admitted(payload.value, user, wrapper_id, false);
  const auto expected = record_for(wrapper_id, payload_id);
  need(read_exact(receipt.value, expected.size()) == expected &&
       read_exact(payload.value, 3) == "abc",
       "committed receipt must bind the exact wrapper and exact payload");
  return Committed{wrapper_id, payload_id, receipt_id};
}

static void check(HANDLE preview, const FILE_ID_INFO& preview_id, PSID user) {
  constexpr auto publish = inert_tx::CommitDestination::stationary_receipt;
  inert_tx::absent(preview, ready_wrapper, true);
  inert_tx::absent(preview, incomplete_wrapper, true);
  {
    Handle ready(inert_tx::opened(preview, ready_wrapper, nt_create, inert_tx::stage_writer, true));
    Handle incomplete(inert_tx::opened(preview, incomplete_wrapper, nt_create, inert_tx::stage_writer, true));
    const auto ready_id = inert_tx::admitted(ready.value, user, preview_id, true);
    const auto incomplete_id = inert_tx::admitted(incomplete.value, user, preview_id, true);
    need(!identical(ready_id, incomplete_id), "stationary wrapper and incomplete sibling are distinct");
    const auto incomplete_payload = inert_tx::write_leaf(incomplete.value, payload_name, "abc", user, incomplete_id);
    std::size_t offset = 0;
    auto payload = m70_held_write::write_one(ready.value, ready_id, user, fixed_payload,
        [&](unsigned char* target, DWORD capacity) -> DWORD {
          constexpr std::string_view input = "abc";
          if (offset == input.size() || capacity == 0) return 0;
          *target = static_cast<unsigned char>(input[offset++]);
          return 1;
        });
    need(m70_held_write::exact_single_child(ready.value, payload_name, false) &&
         !lookup(preview, preview_id, user, true) && !lookup(preview, preview_id, user, false),
         "prepared stationary wrapper is invisible without a committed receipt");

    const auto expected = record_for(ready_id, payload.identity);
    auto pending = create_pending(ready.value, ready_id, user, false, expected);
    const auto receipt_id = inert_tx::admitted(pending->value, user, ready_id, false);
    need(!lookup(preview, preview_id, user, true),
         "flushed pending receipt is still invisible to a fresh lookup");
    const auto result = inert_tx::promote(pending->value, ready.value, publish);
    need(result.committed, "stationary receipt no-replace promotion failed", result.code);
    inert_tx::absent(ready.value, pending_leaf, false);
    const auto visible = lookup(preview, preview_id, user, true);
    need(visible && identical(visible->wrapper, ready_id) &&
         identical(visible->payload, payload.identity) && identical(visible->receipt, receipt_id) &&
         identical(visible->payload, inert_tx::admitted(payload.held->value, user, ready_id, false)),
         "receipt makes the original stationary wrapper and held payload visible");

    auto duplicate = create_pending(ready.value, ready_id, user, true, expected);
    const auto duplicate_id = inert_tx::admitted(duplicate->value, user, ready_id, false);
    const auto collision = inert_tx::promote(duplicate->value, ready.value, publish);
    need(!collision.committed && static_cast<DWORD>(collision.code) == inert_tx::name_collision,
         "second receipt cannot overwrite the committed identity", collision.code);
    const auto warmed = lookup(preview, preview_id, user, true);
    need(warmed && identical(warmed->receipt, receipt_id) && !lookup(preview, preview_id, user, false),
         "duplicate leaves the exact committed receipt and incomplete sibling untouched");

    // No remaining commit attempt. Tear down only these exact inert objects.
    duplicate.reset();
    pending.reset();
    payload.held.reset();
    // Inert helpers' 64-byte reader is intentionally too small for receipts.
    // Compare the exact record before marking that one opened file for removal.
    const std::array names{inert_tx::final_receipt_leaf, duplicate_leaf};
    const std::array ids{receipt_id, duplicate_id};
    for (std::size_t i = 0; i < names.size(); ++i) {
      Handle current(inert_tx::opened(ready.value, names[i], nt_open,
                                      inert_tx::file_reader | DELETE, false));
      need(identical(ids[i], inert_tx::admitted(current.value, user, ready_id, false)) &&
           read_exact(current.value, expected.size()) == expected,
           "teardown only exact stationary inert receipts");
      FILE_DISPOSITION_INFO remove{TRUE};
      win(SetFileInformationByHandle(current.value, FileDispositionInfo, &remove,
                                     static_cast<DWORD>(sizeof(remove))), "remove only tested receipt");
    }
    inert_tx::check_leaf(ready.value, payload_name, "abc", user, ready_id, payload.identity, true);
    inert_tx::check_leaf(incomplete.value, payload_name, "abc", user, incomplete_id, incomplete_payload, true);
    need(identical(ready_id, inert_tx::admitted(ready.value, user, preview_id, true)) &&
         identical(incomplete_id, inert_tx::admitted(incomplete.value, user, preview_id, true)),
         "teardown only the two fixture wrapper identities");
    inert_tx::mark_directory_removed(ready.value);
    inert_tx::mark_directory_removed(incomplete.value);
  }
  inert_tx::absent(preview, ready_wrapper, true);
  inert_tx::absent(preview, incomplete_wrapper, true);
}

}  // namespace stationary_receipt
