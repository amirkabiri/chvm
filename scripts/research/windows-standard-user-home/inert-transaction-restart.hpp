#pragma once

// Separate-process fixture only. The supervisor creates the two roots and
// holds them; each worker reopens the native ancestry without inherited handles.
namespace inert_restart {
enum Entry : size_t {
  Ordinary, Preview, OrdinaryControl, CompleteDirectory, CompletePayload,
  CompleteRecord, IncompleteDirectory, IncompletePayload, EvidenceCount
};
using Evidence = std::array<FILE_ID_INFO, EvidenceCount>;
constexpr auto write_phase = L"--write-restart-fixture";
constexpr auto recover_phase = L"--recover-restart-fixture";

static int nibble(wchar_t ch) {
  if (ch >= L'0' && ch <= L'9') return ch - L'0';
  if (ch >= L'a' && ch <= L'f') return ch - L'a' + 10;
  return -1;
}

static bool valid_nonce(const std::wstring& value) {
  return value.size() == 32 && std::all_of(value.begin(), value.end(), [](wchar_t ch) {
    return nibble(ch) >= 0;
  });
}

static std::wstring encode(const FILE_ID_INFO& id) {
  constexpr wchar_t hex[] = L"0123456789abcdef";
  std::wstring value;
  for (int shift = 60; shift >= 0; shift -= 4) value += hex[(id.VolumeSerialNumber >> shift) & 15];
  for (const auto b : id.FileId.Identifier) {
    value += hex[b >> 4];
    value += hex[b & 15];
  }
  return value;
}

static FILE_ID_INFO decode(const std::wstring& value) {
  need(value.size() == 48 && std::all_of(value.begin(), value.end(), [](wchar_t ch) {
    return nibble(ch) >= 0;
  }), "bounded synthetic restart identity tuple");
  FILE_ID_INFO id{};
  for (size_t i = 0; i < 16; ++i) {
    id.VolumeSerialNumber = (id.VolumeSerialNumber << 4) | static_cast<ULONGLONG>(nibble(value[i]));
  }
  for (size_t i = 0; i < sizeof(id.FileId.Identifier); ++i) {
    id.FileId.Identifier[i] = static_cast<BYTE>(16 * nibble(value[16 + 2 * i]) +
                                                nibble(value[17 + 2 * i]));
  }
  return id;
}

static void write_incomplete_and_complete(HANDLE ordinary, HANDLE preview, PSID user, const Evidence& known) {
  using namespace inert_tx;
  absent(preview, installed_name, true);
  absent(preview, stage_name, true);
  absent(preview, abandoned_name, true);
  write_leaf(ordinary, ordinary_leaf, ordinary_bytes, user, known[Ordinary]);

  {
    Handle staging(opened(preview, stage_name, nt_create, stage_writer, true));
    const auto id = admitted(staging.value, user, known[Preview], true);
    const auto payload_id = write_leaf(staging.value, payload_leaf, payload, user, known[Preview]);
    const auto record_id = write_leaf(staging.value, record_leaf, record, user, known[Preview]);
    const auto result = promote(staging.value, preview);
    need(result.committed, "writer committed complete synthetic stage", result.code);
    Handle committed(opened(preview, installed_name, nt_open, read_directory, true, shared));
    need(identical(id, admitted(committed.value, user, known[Preview], true)),
         "writer verifies the same committed directory");
    check_leaf(committed.value, payload_leaf, payload, user, known[Preview], payload_id);
    check_leaf(committed.value, record_leaf, record, user, known[Preview], record_id);
  }
  absent(preview, stage_name, true);
  {
    Handle incomplete(opened(preview, abandoned_name, nt_create, stage_writer, true));
    admitted(incomplete.value, user, known[Preview], true);
    write_leaf(incomplete.value, payload_leaf, payload, user, known[Preview]);
    absent(incomplete.value, record_leaf, false);
  }
  // Intentionally no removal. The entire standard-user writer exits here.
}

static void recover(HANDLE ordinary, HANDLE preview, PSID user, const Evidence& known) {
  using namespace inert_tx;
  {
    Handle complete(opened(preview, installed_name, nt_open, stage_writer, true));
    Handle incomplete(opened(preview, abandoned_name, nt_open, stage_writer, true));
    const auto complete_id = admitted(complete.value, user, known[Preview], true);
    const auto incomplete_id = admitted(incomplete.value, user, known[Preview], true);
    need(identical(complete_id, known[CompleteDirectory]) &&
         identical(incomplete_id, known[IncompleteDirectory]) &&
         !identical(complete_id, incomplete_id), "fresh lookup selects only the original complete directory");
    absent(incomplete.value, record_leaf, false);
    check_leaf(incomplete.value, payload_leaf, payload, user, known[Preview], known[IncompletePayload]);
    check_leaf(complete.value, payload_leaf, payload, user, known[Preview], known[CompletePayload]);
    check_leaf(complete.value, record_leaf, record, user, known[Preview], known[CompleteRecord]);
    check_leaf(ordinary, ordinary_leaf, ordinary_bytes, user, known[Ordinary], known[OrdinaryControl]);
    absent(ordinary, installed_name, true);

    check_leaf(incomplete.value, payload_leaf, payload, user, known[Preview], known[IncompletePayload], true);
    mark_directory_removed(incomplete.value);
    check_leaf(complete.value, payload_leaf, payload, user, known[Preview], known[CompletePayload], true);
    check_leaf(complete.value, record_leaf, record, user, known[Preview], known[CompleteRecord], true);
    mark_directory_removed(complete.value);
  }
  absent(preview, installed_name, true);
  absent(preview, abandoned_name, true);
  absent(preview, stage_name, true);
  check_leaf(ordinary, ordinary_leaf, ordinary_bytes, user, known[Ordinary], known[OrdinaryControl], true);
  need(identical(known[Ordinary], admitted(ordinary, user, known[Ordinary], true, true)) &&
       identical(known[Preview], admitted(preview, user, known[Preview], true, true)),
       "fresh cleanup holds the original two roots throughout");
}

static void worker(bool writer, const std::wstring& nonce, const Evidence& known) {
  using namespace inert_tx;
  need(valid_nonce(nonce), "exact minted restart scope");
  Handle token;
  win(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "read restart worker primary token");
  check_primary_identity(GetCurrentProcess(), user_sid(token.value));
  const auto meta = token_info(token.value, TokenUser);
  auto* user = reinterpret_cast<const TOKEN_USER*>(meta.data())->User.Sid;
  const auto registered = registered_profile(token.value);
  const auto known_folder = known_local_data();
  require_registered_path(registered, known_folder);
  auto ancestry = admit_profile_path(known_folder, user);
  verify_registered_parent(registered, ancestry);
  const auto root = ancestry.back()->value;
  const auto unique = L"chvm-profile-fixture-" + nonce;
  Handle ordinary(opened(root, unique + L"-ordinary", nt_open, directory_data, true));
  Handle preview(opened(root, unique + L"-preview", nt_open, directory_data, true));
  need(identical(known[Ordinary], admitted(ordinary.value, user, known[Ordinary], true, true)) &&
       identical(known[Preview], admitted(preview.value, user, known[Preview], true, true)) &&
       !identical(known[Ordinary], known[Preview]), "restart worker independently re-admits both original roots");
  if (writer) write_incomplete_and_complete(ordinary.value, preview.value, user, known);
  else recover(ordinary.value, preview.value, user, known);
}

static void capture(HANDLE ordinary, HANDLE preview, PSID user, Evidence& out) {
  using namespace inert_tx;
  auto read = [&](HANDLE parent, const wchar_t* name, std::string_view bytes, const FILE_ID_INFO& anchor) {
    Handle file(opened(parent, name, nt_open, file_reader, false));
    const auto id = admitted(file.value, user, anchor, false);
    check_leaf(parent, name, bytes, user, anchor, id);
    return id;
  };
  out[OrdinaryControl] = read(ordinary, ordinary_leaf, ordinary_bytes, out[Ordinary]);
  Handle complete(opened(preview, installed_name, nt_open, read_directory, true));
  out[CompleteDirectory] = admitted(complete.value, user, out[Preview], true);
  out[CompletePayload] = read(complete.value, payload_leaf, payload, out[Preview]);
  out[CompleteRecord] = read(complete.value, record_leaf, record, out[Preview]);
  Handle incomplete(opened(preview, abandoned_name, nt_open, read_directory, true));
  out[IncompleteDirectory] = admitted(incomplete.value, user, out[Preview], true);
  out[IncompletePayload] = read(incomplete.value, payload_leaf, payload, out[Preview]);
  absent(incomplete.value, record_leaf, false);
}

struct CompletedWorker {
  std::unique_ptr<Handle> process;
  DWORD id;
};

static CompletedWorker launch(const wchar_t* operation, const std::wstring& nonce,
                              const Evidence& known, size_t count,
                              const std::wstring& expected_user, const char* stage) {
  const auto exe = executable_path();
  auto command = quote(exe) + L" " + operation + L" " + nonce;
  for (size_t i = 0; i < count; ++i) command += L" " + encode(known[i]);
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION child{};
  win(CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE,
    CREATE_SUSPENDED | CREATE_NO_WINDOW, nullptr, nullptr, &startup, &child),
    "create fixed restart worker without inheriting handles");
  Handle thread(child.hThread);
  auto process = std::make_unique<Handle>(child.hProcess);
  try {
    check_primary_identity(process->value, expected_user);
    need(ResumeThread(thread.value) == 1, "resume verified restart worker", GetLastError());
    need(WaitForSingleObject(process->value, 15000) == WAIT_OBJECT_0, "restart worker bounded lifetime");
    DWORD code = 1;
    win(GetExitCodeProcess(process->value, &code), "read reaped restart worker outcome");
    need(code == 0, stage, code);
  } catch (...) {
    if (WaitForSingleObject(process->value, 0) != WAIT_OBJECT_0) {
      TerminateProcess(process->value, 93);
      WaitForSingleObject(process->value, 3000);
    }
    throw;
  }
  return {std::move(process), child.dwProcessId};
}

static void run(const std::wstring& nonce, const std::wstring& expected_user, PSID user,
                HANDLE ordinary, HANDLE preview, const FILE_ID_INFO& ordinary_id,
                const FILE_ID_INFO& preview_id) {
  Evidence known{};
  known[Ordinary] = ordinary_id;
  known[Preview] = preview_id;
  const auto writer = launch(write_phase, nonce, known, 2, expected_user, "inert restart writer failed");
  // The writer has exited and all its own handles are gone. Capture only
  // exact fixture bytes/identity without changing state, then start a new worker.
  need(WaitForSingleObject(writer.process->value, 0) == WAIT_OBJECT_0, "writer fully reaped before lookup");
  capture(ordinary, preview, user, known);
  const auto reader = launch(recover_phase, nonce, known, EvidenceCount, expected_user,
                             "fresh inert restart reader failed");
  need(reader.id != writer.id, "fresh reader is a distinct process");
  inert_tx::absent(preview, inert_tx::installed_name, true);
  inert_tx::absent(preview, inert_tx::abandoned_name, true);
  inert_tx::absent(ordinary, inert_tx::ordinary_leaf, false);
}
}  // namespace inert_restart
