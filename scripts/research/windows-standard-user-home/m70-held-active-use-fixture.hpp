#pragma once

// Disposable harness only. Same stock transaction lease and 74 generated
// synthetic members; the only executable is this already staged harness.
namespace held_active_fixture {
namespace hw = chvm::m70_synthetic_native;
namespace io = chvm::m70_synthetic_io;
namespace host = chvm::m70_synthetic_host;
namespace retire = held_retirement_fixture;
constexpr DWORD timeout_ms = 30000;
constexpr DWORD abrupt_exit = 86;
constexpr auto evidence_name = L"synthetic-active-use-v1";
constexpr auto hold_failure = "open fixed leaf through held transaction directory";

enum E : std::size_t { challenge, response, stop_child, child_stopping, armed, reaped, finish, event_count };
using Events = std::array<HANDLE, event_count>;

static void signal(HANDLE event) { host::win(SetEvent(event), "signal fixed inert event"); }
static void await(HANDLE object) {
  const DWORD wait = WaitForSingleObject(object, timeout_ms);
  host::need(wait == WAIT_OBJECT_0, "bounded inert wait did not signal", wait);
}
static void expect_exit(HANDLE process, DWORD expected) {
  await(process);
  DWORD actual = 0;
  host::win(GetExitCodeProcess(process, &actual), "get exact inert process exit status");
  host::need(actual == expected, "exact inert process exit status", actual);
}
static std::uintptr_t bounded_handle(std::wstring_view value) {
  host::need(!value.empty() && value.size() <= 15, "bounded inherited fixture handle text");
  std::uintptr_t result = 0;
  for (const auto digit : value) {
    host::need(digit >= L'0' && digit <= L'9', "decimal inherited fixture handle only");
    result = (result * 10) + static_cast<std::uintptr_t>(digit - L'0');
  }
  host::need(result != 0, "inherited fixture handles cannot be null");
  return result;
}

struct Attributes {
  std::vector<unsigned char> bytes;
  LPPROC_THREAD_ATTRIBUTE_LIST value = nullptr;
  explicit Attributes(HANDLE* allow, std::size_t count) {
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    host::need(size > 0 && size <= 65536, "bounded fixture handle-list size");
    bytes.resize(size);
    auto* const buffer = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(bytes.data());
    host::win(InitializeProcThreadAttributeList(buffer, 1, 0, &size),
              "initialize fixture handle allowlist");
    value = buffer;
    const BOOL updated = UpdateProcThreadAttribute(value, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        allow, sizeof(HANDLE) * count, nullptr, nullptr);
    if (!updated) {
      const DWORD code = GetLastError();
      DeleteProcThreadAttributeList(value);
      value = nullptr;
      throw host::Failure{"set explicit fixture handle allowlist", code};
    }
  }
  ~Attributes() { if (value) DeleteProcThreadAttributeList(value); }
};

static void spawn(const wchar_t* role, HANDLE* allow, std::size_t count, host::Handle& process) {
  const auto image = executable_path();  // same read/execute-only harness from existing bootstrap
  const auto slash = image.find_last_of(L'\\');
  host::need(slash != std::wstring::npos && image.substr(slash + 1) == L"harness.exe",
             "only the exact staged fixture image leaf");
  const auto cwd = image.substr(0, slash);
  host::Handle parent(CreateFileW(cwd.c_str(), host::read_directory, host::hold_directory, nullptr,
                        OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  host::need(parent.value != INVALID_HANDLE_VALUE, "hold fixed fixture executable parent", GetLastError());
  host::check_handle(parent.value, true);
  host::Handle image_hold(io::opened(parent.value, L"harness.exe", host::nt_open,
                                      io::file_reader, false, FILE_SHARE_READ));
  host::check_handle(image_hold.value, false);
  std::wstring command = quote(image) + L" " + role;
  for (std::size_t i = 0; i < count; ++i) {
    DWORD flags = 0;
    host::win(GetHandleInformation(allow[i], &flags), "verify each explicit inherited event");
    host::need((flags & HANDLE_FLAG_INHERIT) != 0, "only deliberate inheritable events");
    command += L" " + std::to_wstring(reinterpret_cast<std::uintptr_t>(allow[i]));
  }
  STARTUPINFOEXW start{};
  PROCESS_INFORMATION created{};
  DWORD flags = CREATE_SUSPENDED;
  std::unique_ptr<Attributes> attrs;
  start.StartupInfo.cb = static_cast<DWORD>(sizeof(STARTUPINFOW));
  if (count != 0) {
    attrs = std::make_unique<Attributes>(allow, count);
    start.lpAttributeList = attrs->value;
    start.StartupInfo.cb = static_cast<DWORD>(sizeof(start));
    flags |= EXTENDED_STARTUPINFO_PRESENT;
  }
  host::win(CreateProcessW(image.c_str(), command.data(), nullptr, nullptr, count != 0, flags,
                           nullptr, cwd.c_str(), &start.StartupInfo, &created),
            "start only fixed synthetic harness role");
  process.value = created.hProcess;
  host::Handle thread(created.hThread);
  try {
    check_primary_identity(process.value, own_user());
    std::array<wchar_t, MAX_PATH> actual{};
    DWORD chars = static_cast<DWORD>(actual.size());
    host::win(QueryFullProcessImageNameW(process.value, 0, actual.data(), &chars),
              "read suspended fixture image name");
    host::need(CompareStringOrdinal(image.data(), static_cast<int>(image.size()),
                   actual.data(), static_cast<int>(chars), TRUE) == CSTR_EQUAL,
               "suspended image is the already held fixture PE");
    const DWORD previous = ResumeThread(thread.value);
    host::need(previous == 1, "resume only verified synthetic role", previous);
  } catch (...) {
    TerminateProcess(process.value, 91); // fixture process created above, not a PID
    WaitForSingleObject(process.value, timeout_ms);
    throw;
  }
}

struct Qualified {
  const host::HostLease& h;
  retire::Wrapper w;
  host::Handle lease, receipt, payload;
  FILE_ID_INFO receipt_id{}, payload_id{};
  std::unique_ptr<hw::Stage> tree;
  std::string binding;

  explicit Qualified(const host::HostLease& h_arg)
      : h(h_arg), w(h), lease(hw::take_lease(w.store.value, h.owner(), w.store_id, false)),
        receipt(io::opened(w.wrapper.value, io::final_receipt_leaf, host::nt_open,
                           io::file_reader, false, FILE_SHARE_READ)),
        payload(io::opened(w.wrapper.value, hw::payload_root, host::nt_open,
                           host::read_directory, true)) {
    io::absent(h.local_app_data(), L"chvm-windows-x64-m70-v2", true);
    hw::qualify_wrapper(w.wrapper.value, w.wrapper_id, h.owner());
    receipt_id = io::admitted(receipt.value, h.owner(), w.wrapper_id, false);
    payload_id = io::admitted(payload.value, h.owner(), w.wrapper_id, true);
    tree = std::make_unique<hw::Stage>(payload.value, payload_id, h.owner(), false);
    tree->rehash_existing();
    tree->qualify_tree();
    const auto record = hw::make_record(w.store_id, w.wrapper_id, *tree);
    host::need(hw::read_exact(receipt.value, record.size()) == record,
               "active-use fixture binds original full held ready receipt");
    const auto lock_id = io::admitted(lease.value, h.owner(), w.store_id, false);
    // Compact digest over exact receipt bytes, receipt identity and lease
    // identity. Receipt itself binds store, wrapper and complete held tree.
    hw::Sha256 hash;
    auto input = record + hw::id_text(receipt_id) + hw::id_text(lock_id);
    host::need(BCryptHashData(hash.value,
        reinterpret_cast<PUCHAR>(input.data()),
        static_cast<ULONG>(input.size()), 0) >= 0, "bind held active-use identities");
    std::array<unsigned char, 32> result{};
    host::need(BCryptFinishHash(hash.value, result.data(), static_cast<ULONG>(result.size()), 0) >= 0,
               "finalize held active-use digest");
    constexpr char hex[] = "0123456789abcdef";
    for (const auto item : result) {
      binding += hex[item >> 4];
      binding += hex[item & 15];
    }
  }
};

static void publish(const Qualified& q, HANDLE evidence, const FILE_ID_INFO& evidence_id,
                    io::ReceiptDestination destination, const std::string& record) {
  const auto pending = hw::create_pending(evidence, evidence_id, q.h.owner(), record);
  const auto prior = io::admitted(pending->value, q.h.owner(), evidence_id, false);
  const auto moved = io::rename_receipt(pending->value, evidence, destination);
  host::need(moved.committed, "publish fixed immutable synthetic use evidence", moved.code);
  const auto name = destination == io::ReceiptDestination::ready ?
                     io::final_receipt_leaf : io::retired_receipt_leaf;
  host::Handle rebound(io::opened(evidence, name, host::nt_open, io::file_reader, false, io::shared));
  host::need(host::identical(prior, io::admitted(rebound.value, q.h.owner(), evidence_id, false)) &&
             hw::read_exact(rebound.value, record.size()) == record,
             "same held synthetic use-evidence file");
}
static std::string read_bound(const Qualified& q, HANDLE evidence, const FILE_ID_INFO& evidence_id,
                              const wchar_t* name) {
  host::Handle record(io::opened(evidence, name, host::nt_open, io::file_reader, false, FILE_SHARE_READ));
  (void)io::admitted(record.value, q.h.owner(), evidence_id, false);
  const auto prefix = "chvm-synthetic-active-use-v1:" + q.binding + ":";
  auto value = hw::read_exact(record.value, prefix.size() + 33);
  host::need(value.starts_with(prefix) && value.back() == '\n' &&
            value.substr(prefix.size(), 32).find_first_not_of("0123456789abcdef") == std::string::npos,
            "cold control requires exact bound fixed active-use record");
  return value;
}

static void supervisor(Events& events, bool abrupt) {
  const auto h = host::HostLease::current_user();
  const Qualified q(h);
  host::Handle evidence(io::opened(q.w.store.value, evidence_name, io::nt_create,
                                    io::directory_data, true));
  const auto evidence_id = io::admitted(evidence.value, h.owner(), q.w.store_id, true);
  std::array<unsigned char, 16> random{};
  host::need(BCryptGenRandom(nullptr, random.data(), static_cast<ULONG>(random.size()),
                             BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0, "generate fresh synthetic use nonce");
  std::string record = "chvm-synthetic-active-use-v1:" + q.binding + ":";
  constexpr char hex[] = "0123456789abcdef";
  for (const auto item : random) { record += hex[item >> 4]; record += hex[item & 15]; }
  record += '\n';
  publish(q, evidence.value, evidence_id, io::ReceiptDestination::ready, record);
  host::Handle child_process;
  spawn(L"--m70-active-child", events.data(), 4, child_process);
  // Supervisor's child event copies are not what the controller observes.
  for (std::size_t i = 0; i < 4; ++i)
    host::win(CloseHandle(std::exchange(events[i], INVALID_HANDLE_VALUE)), "close supervisor child-event copy");
  signal(events[armed]);
  if (abrupt) {
    await(events[finish]);
    ExitProcess(abrupt_exit);
  }
  expect_exit(child_process.value, 0); // retain the original process handle; no PID lookup
  signal(events[reaped]);
  await(events[finish]);
  publish(q, evidence.value, evidence_id, io::ReceiptDestination::retired, record);
}

enum class Probe { busy, abrupt, orderly };
static void contender(Probe expected) {
  const auto h = host::HostLease::current_user();
  if (expected == Probe::busy) {
    retire::Wrapper w(h);
    retire::refuse(hold_failure, [&] { host::Handle lease(hw::take_lease(
        w.store.value, h.owner(), w.store_id, false)); }, 0xC0000043);
    return;
  }
  const Qualified q(h);
  host::Handle evidence(io::opened(q.w.store.value, evidence_name, host::nt_open, host::read_directory, true));
  const auto evidence_id = io::admitted(evidence.value, h.owner(), q.w.store_id, true);
  const auto record = read_bound(q, evidence.value, evidence_id, io::final_receipt_leaf);
  io::absent(evidence.value, hw::pending_leaf, false);
  auto require_completion = [&] {
    const auto marker = io::attempt(evidence.value, io::retired_receipt_leaf, host::nt_open,
                                    io::file_reader, false, FILE_SHARE_READ);
    host::Handle observed(marker.handle);
    host::need(!hw::is_absent(marker), "armed synthetic use has no completion");
    host::need(marker.status >= 0 && observed.value && observed.value != INVALID_HANDLE_VALUE,
               "synthetic completion is a direct held record", static_cast<DWORD>(marker.status));
    const auto completion_id = io::admitted(observed.value, h.owner(), evidence_id, false);
    host::need(hw::read_exact(observed.value, record.size()) == record &&
               host::identical(completion_id, io::admitted(observed.value, h.owner(), evidence_id, false)),
               "only a matching complete synthetic use pair permits cold admission");
  };
  if (expected == Probe::abrupt)
    retire::refuse("armed synthetic use has no completion", require_completion);
  else
    require_completion();
}

static void cold(const wchar_t* role) {
  host::Handle result;
  spawn(role, nullptr, 0, result);
  expect_exit(result.value, 0);
}
static void controller(bool abrupt) {
  // Existing standard-user HostLease admission also refuses impersonation.
  const auto h = host::HostLease::current_user();
  io::absent(h.local_app_data(), L"chvm-windows-x64-m70-v2", true);
  SECURITY_ATTRIBUTES inherit{static_cast<DWORD>(sizeof(SECURITY_ATTRIBUTES)), nullptr, TRUE};
  std::array<std::unique_ptr<host::Handle>, event_count> owned{};
  Events events{};
  for (std::size_t i = 0; i < events.size(); ++i) {
    owned[i] = std::make_unique<host::Handle>(CreateEventW(&inherit, FALSE, FALSE, nullptr));
    events[i] = owned[i]->value;
    host::need(events[i] != nullptr, "create explicit anonymous fixture event", GetLastError());
  }
  host::Handle supervisor_process;
  spawn(abrupt ? L"--m70-active-supervisor-abrupt" : L"--m70-active-supervisor-normal",
        events.data(), events.size(), supervisor_process);
  await(events[armed]);
  signal(events[challenge]);
  await(events[response]);
  cold(L"--m70-active-contender-busy");
  if (abrupt) {
    signal(events[finish]);
    expect_exit(supervisor_process.value, abrupt_exit);
    signal(events[challenge]);
    await(events[response]); // exact same child answers after supervisor's process death
    cold(L"--m70-active-contender-abrupt");
    signal(events[challenge]);
    await(events[response]);
    signal(events[stop_child]);
    await(events[child_stopping]);  // no process-exit claim from this acknowledgement
  } else {
    signal(events[stop_child]);
    await(events[reaped]); // supervisor waited on its original CreateProcess HANDLE
    cold(L"--m70-active-contender-busy");
    signal(events[finish]);
    expect_exit(supervisor_process.value, 0);
    cold(L"--m70-active-contender-normal");
  }
}

static void child(const Events& events) {
  const std::array handles{events[stop_child], events[challenge]};
  for (unsigned int count = 0; count < 4; ++count) {
    const auto status = WaitForMultipleObjects(static_cast<DWORD>(handles.size()), handles.data(),
                                                FALSE, timeout_ms);
    if (status == WAIT_OBJECT_0) { signal(events[child_stopping]); return; }
    host::need(status == WAIT_OBJECT_0 + 1, "bounded inert child stop/challenge", status);
    signal(events[response]);
  }
  throw host::Failure{"too many inert child challenges", 0};
}

static bool run(int argc, wchar_t** argv) {
  if (argc < 2) return false;
  const std::wstring_view role(argv[1]);
  if (!role.starts_with(L"--m70-active-")) return false;
  if (role == L"--m70-active-controller-normal" || role == L"--m70-active-controller-abrupt") {
    host::need(argc == 2, "no controller arguments");
    controller(role == L"--m70-active-controller-abrupt");
    return true;
  }
  if (role == L"--m70-active-contender-busy" || role == L"--m70-active-contender-normal" ||
      role == L"--m70-active-contender-abrupt") {
    host::need(argc == 2, "no contender arguments");
    contender(role == L"--m70-active-contender-busy" ? Probe::busy :
              role == L"--m70-active-contender-abrupt" ? Probe::abrupt : Probe::orderly);
    return true;
  }
  const bool is_child = role == L"--m70-active-child";
  host::need(is_child || role == L"--m70-active-supervisor-normal" ||
              role == L"--m70-active-supervisor-abrupt", "only fixed active-use roles");
  const std::size_t handles = is_child ? 4 : event_count;
  host::need(static_cast<std::size_t>(argc) == handles + 2, "fixed private event count");
  Events events{};
  for (std::size_t i = 0; i < handles; ++i)
    events[i] = reinterpret_cast<HANDLE>(bounded_handle(argv[i + 2]));
  if (is_child) child(events);
  else supervisor(events, role == L"--m70-active-supervisor-abrupt");
  return true;
}
} // namespace held_active_fixture
