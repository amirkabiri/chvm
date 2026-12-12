// Two-slot Windows retention fixture; exclusively disposable synthetic files.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <optional>
#include <cstdint>
#include <vector>
#include <winternl.h>
#include <array>
#include <cstddef>
#include <cstring>
#include <cwchar>
#include <iostream>
#include <string>
#include <string_view>

struct Failure { const char* stage; DWORD code; };
static void require(bool result, const char* stage, DWORD code = 0) {
  if (!result) throw Failure{stage, code};
}
static void checked(BOOL result, const char* stage) {
  if (!result) throw Failure{stage, GetLastError()};
}

struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
  Handle(Handle&& other) noexcept : value(other.value) { other.value = INVALID_HANDLE_VALUE; }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};

struct PrivateAcl {
  PSECURITY_DESCRIPTOR value = nullptr;
  PrivateAcl() {
    Handle token;
    checked(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "process token");
    alignas(TOKEN_USER) std::array<BYTE, 4096> buffer{};
    DWORD size = 0;
    checked(GetTokenInformation(token.value, TokenUser, buffer.data(),
      static_cast<DWORD>(buffer.size()), &size), "fixture token owner");
    const auto* user = reinterpret_cast<const TOKEN_USER*>(buffer.data());
    LPWSTR sid = nullptr;
    checked(ConvertSidToStringSidW(user->User.Sid, &sid), "fixture SID");
    const std::wstring owner(sid);
    LocalFree(sid);
    const auto acl = L"O:" + owner + L"D:P(A;;FA;;;SY)(A;;FA;;;" + owner + L")";
    checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.c_str(),
      SDDL_REVISION_1, &value, nullptr), "private ACL");
  }
  ~PrivateAcl() { if (value) LocalFree(value); }
};

static constexpr DWORD share_read_write = FILE_SHARE_READ | FILE_SHARE_WRITE;
static constexpr DWORD share_all = share_read_write | FILE_SHARE_DELETE;
static constexpr ULONG nt_open = 1, nt_create = 2;
static constexpr ULONG nt_sync_noalert = 0x20, nt_open_reparse = 0x00200000;
using OpenRelative = NTSTATUS (NTAPI *)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES,
  PIO_STATUS_BLOCK, PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);

static OpenRelative relative_api() {
  const auto p = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCreateFile");
  require(p != nullptr, "native relative open API");
  OpenRelative open = nullptr;
  static_assert(sizeof(open) == sizeof(p));
  memcpy(&open, &p, sizeof(open));
  return open;
}

static Handle relative(HANDLE parent, const wchar_t* leaf, ACCESS_MASK access,
                       ULONG shares, ULONG disposition, PSECURITY_DESCRIPTOR acl = nullptr) {
  const size_t count = std::wcslen(leaf);
  require(count > 0 && count <= 40 && std::wcspbrk(leaf, L"/\\:") == nullptr &&
          std::wcscmp(leaf, L".") != 0 && std::wcscmp(leaf, L"..") != 0,
          "fixed single leaf name");
  const USHORT bytes = static_cast<USHORT>(count * sizeof(wchar_t));
  UNICODE_STRING name{bytes, bytes, const_cast<PWSTR>(leaf)};
  OBJECT_ATTRIBUTES attr{};
  attr.Length = static_cast<ULONG>(sizeof(attr));
  attr.RootDirectory = parent;
  attr.ObjectName = &name;
  attr.Attributes = 0x00000040;  // OBJ_CASE_INSENSITIVE
  attr.SecurityDescriptor = acl;
  IO_STATUS_BLOCK io{};
  Handle out;
  const auto status = relative_api()(&out.value, access | SYNCHRONIZE, &attr, &io, nullptr,
    FILE_ATTRIBUTE_NORMAL, shares, disposition, nt_sync_noalert | nt_open_reparse,
    nullptr, 0);
  require(status >= 0, "native single-leaf open", static_cast<DWORD>(status));
  return out;
}

static FILE_ID_INFO check_object(HANDLE h, bool directory, bool single_link = false) {
  FILE_ATTRIBUTE_TAG_INFO tag{};
  checked(GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tag,
    static_cast<DWORD>(sizeof(tag))), "query opened object tag");
  require((tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0, "reject reparse object");
  require(((tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory,
          "require expected opened object type");
  if (single_link) {
    BY_HANDLE_FILE_INFORMATION info{};
    checked(GetFileInformationByHandle(h, &info), "query record link count");
    require(info.nNumberOfLinks == 1, "reject multiply-linked record");
  }
  FILE_ID_INFO identity{};
  checked(GetFileInformationByHandleEx(h, FileIdInfo, &identity,
    static_cast<DWORD>(sizeof(identity))), "query opened object identity");
  return identity;
}

static bool same_volume(const FILE_ID_INFO& a, const FILE_ID_INFO& b) {
  return a.VolumeSerialNumber == b.VolumeSerialNumber;
}

static Handle open_anchor(const wchar_t* path) {
  Handle h(CreateFileW(path, FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
    share_read_write, nullptr, OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  require(h.value != INVALID_HANDLE_VALUE, "open inert fixed-path disposable parent",
          GetLastError());
  check_object(h.value, true);
  DWORD flags = 0;
  wchar_t fs[16]{};
  checked(GetVolumeInformationByHandleW(h.value, nullptr, 0, nullptr, nullptr, &flags,
    fs, 16), "query opened volume capability");
  require((flags & FILE_PERSISTENT_ACLS) && std::wstring_view(fs) == L"NTFS",
          "require persistent-ACL NTFS");
  return h;
}

static Handle directory(HANDLE parent, const wchar_t* leaf, bool writable = false) {
  const ACCESS_MASK access = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | READ_CONTROL |
    (writable ? FILE_ADD_FILE : 0);
  auto h = relative(parent, leaf, access, share_read_write, nt_open);
  require(same_volume(check_object(parent, true), check_object(h.value, true)),
          "reject cross-volume directory");
  return h;
}


// Only literals in an isolated fixture. In the candidate layout, the
// active valid slot is never opened for write. An interrupted second slot
// must remain invalid by its complete length and digest, not its mtime.
using Bytes = std::vector<UCHAR>;
constexpr size_t payload_bound = 1024;
constexpr size_t header_size = 20;
constexpr size_t digest_size = 32;
constexpr size_t frame_bound = header_size + payload_bound + digest_size;
constexpr std::array<UCHAR, 8> prefix{'C','H','V','M','T','E','S','T'};
constexpr std::array<const wchar_t*, 2> names{L"slot-a", L"slot-b"};

static std::array<UCHAR, digest_size> digest(const UCHAR* source, size_t size) {
  BCRYPT_ALG_HANDLE algorithm = nullptr;
  require(BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) >= 0,
          "open fixture SHA-256 provider");
  std::array<UCHAR, digest_size> result{};
  const auto status = BCryptHash(algorithm, nullptr, 0, const_cast<PUCHAR>(source),
     static_cast<ULONG>(size), result.data(), static_cast<ULONG>(result.size()));
  BCryptCloseAlgorithmProvider(algorithm, 0);
  require(status >= 0, "fixture SHA-256");
  return result;
}

static void put_le(Bytes& dest, size_t base_offset, size_t width, uint64_t value) {
  for (size_t i = 0; i < width; ++i) dest[base_offset + i] =
    static_cast<UCHAR>((value >> (8 * i)) & 255);
}

static uint64_t get_le(const Bytes& source, size_t base_offset, size_t width) {
  uint64_t value = 0;
  for (size_t i = 0; i < width; ++i)
    value |= static_cast<uint64_t>(source[base_offset + i]) << (8 * i);
  return value;
}

static Bytes frame(uint64_t sequence, std::string_view payload) {
  require(sequence > 0 && !payload.empty() && payload.size() <= payload_bound,
          "reject unbounded fixture frame before opening a slot");
  Bytes result(header_size + payload.size() + digest_size);
  memcpy(result.data(), prefix.data(), prefix.size());
  put_le(result, 8, 8, sequence);
  put_le(result, 16, 4, payload.size());
  memcpy(result.data() + header_size, payload.data(), payload.size());
  const auto check = digest(result.data(), header_size + payload.size());
  memcpy(result.data() + header_size + payload.size(), check.data(), check.size());
  return result;
}

struct Record {
  uint64_t sequence;
  std::string payload;
};
static std::optional<Record> parse(const Bytes& raw) {
  if (raw.size() < header_size + digest_size + 1 || raw.size() > frame_bound ||
      memcmp(raw.data(), prefix.data(), prefix.size()) != 0) return {};
  const uint64_t sequence = get_le(raw, 8, 8);
  const uint64_t length = get_le(raw, 16, 4);
  if (sequence == 0 || length == 0 || length > payload_bound ||
      raw.size() != header_size + length + digest_size) return {};
  const auto n = static_cast<size_t>(length);
  const auto check = digest(raw.data(), header_size + n);
  if (memcmp(check.data(), raw.data() + header_size + n, check.size()) != 0) return {};
  return Record{sequence, std::string(
    reinterpret_cast<const char*>(raw.data() + header_size), n)};
}

static void check_private(HANDLE h, const PrivateAcl& acl, bool directory) {
  check_object(h, directory, !directory);
  PSECURITY_DESCRIPTOR actual_descriptor = nullptr;
  PSID actual_owner = nullptr;
  PACL dacl = nullptr;
  const DWORD result = GetSecurityInfo(h, SE_FILE_OBJECT,
    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &actual_owner,
    nullptr, &dacl, nullptr, &actual_descriptor);
  struct Cleanup {
    PSECURITY_DESCRIPTOR sd;
    ~Cleanup() { if (sd) LocalFree(sd); }
  } release{actual_descriptor};
  require(result == ERROR_SUCCESS, "read private object DACL by handle", result);
  PSID owner = nullptr;
  BOOL defaulted = FALSE;
  checked(GetSecurityDescriptorOwner(acl.value, &owner, &defaulted), "exact fixture owner");
  SECURITY_DESCRIPTOR_CONTROL flags{};
  DWORD version = 0;
  require(actual_owner && owner && EqualSid(owner, actual_owner) &&
          dacl && IsValidAcl(dacl) && dacl->AceCount == 2 &&
          GetSecurityDescriptorControl(actual_descriptor, &flags, &version) &&
          (flags & SE_DACL_PROTECTED), "protected owner/SYSTEM DACL");
  bool found_owner = false, found_system = false;
  for (DWORD i = 0; i < 2; ++i) {
    void* item = nullptr;
    require(GetAce(dacl, i, &item) && item, "read two ordinary ACEs");
    const auto* hinfo = static_cast<const ACE_HEADER*>(item);
    require(hinfo->AceType == ACCESS_ALLOWED_ACE_TYPE && hinfo->AceFlags == 0 &&
            hinfo->AceSize >= sizeof(ACCESS_ALLOWED_ACE), "ordinary protected ACE");
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(item);
    PSID sid = &ace->SidStart;
    require(IsValidSid(sid) && ace->Mask == FILE_ALL_ACCESS, "exact ACE mask");
    if (!found_owner && EqualSid(sid, owner)) found_owner = true;
    else if (!found_system && IsWellKnownSid(sid, WinLocalSystemSid)) found_system = true;
    else throw Failure{"unexpected private principal", 0};
  }
  require(found_owner && found_system, "exact private principals");
}

static Handle open_file(HANDLE store, const wchar_t* name, const PrivateAcl& acl,
                        ACCESS_MASK access, ULONG disposition = nt_open,
                        ULONG sharing = share_all) {
  auto h = relative(store, name, access | FILE_READ_ATTRIBUTES | READ_CONTROL,
                   sharing, disposition, disposition == nt_create ? acl.value : nullptr);
  check_private(h.value, acl, false);
  require(same_volume(check_object(store, true), check_object(h.value, false, true)),
          "file remains on fixed NTFS fixture volume");
  return h;
}

static std::optional<Record> read_slot(HANDLE store, size_t position, const PrivateAcl& acl) {
  auto h = open_file(store, names.at(position), acl, FILE_READ_DATA);
  Bytes raw(frame_bound + 1);
  DWORD fetched = 0;
  checked(ReadFile(h.value, raw.data(), static_cast<DWORD>(raw.size()), &fetched, nullptr),
          "bounded slot read");
  raw.resize(fetched);
  return parse(raw);
}

static void rewrite_slot(HANDLE store, size_t position, const PrivateAcl& acl, const Bytes& raw) {
  require(raw.size() <= frame_bound, "bounded write before opening a slot");
  auto h = open_file(store, names.at(position), acl, FILE_WRITE_DATA);
  const LARGE_INTEGER start{};
  checked(SetFilePointerEx(h.value, start, nullptr, FILE_BEGIN), "seek inactive slot");
  checked(SetEndOfFile(h.value), "truncate only opened inactive slot");
  DWORD actual = 0;
  checked(WriteFile(h.value, raw.data(), static_cast<DWORD>(raw.size()), &actual, nullptr),
          "write only inactive slot");
  require(actual == raw.size(), "write exact requested fixture bytes");
  checked(FlushFileBuffers(h.value), "flush complete or deliberately interrupted bytes");
}

struct Choice { size_t index; Record record; };
static Choice latest(HANDLE store, const PrivateAcl& acl) {
  const auto left = read_slot(store, 0, acl), right = read_slot(store, 1, acl);
  require(left || right, "at least one slot must independently validate");
  require(!(left && right && left->sequence == right->sequence),
          "ambiguous equal generations are refused");
  if (left && (!right || left->sequence > right->sequence)) return {0, *left};
  return {1, *right};
}

static BOOL lock_now(HANDLE lock) {
  OVERLAPPED range{};
  return LockFileEx(lock, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
    0, 1, 0, &range);
}
static Handle writer_lock(HANDLE store, const PrivateAcl& acl, ULONG disposition = nt_open) {
  return open_file(store, L"lock", acl, FILE_READ_DATA | FILE_WRITE_DATA,
                   disposition, share_read_write);
}

static std::wstring event_name() {
  std::array<UCHAR, 16> n{};
  require(BCryptGenRandom(nullptr, n.data(), static_cast<ULONG>(n.size()),
    BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0, "unique in-memory test event");
  constexpr wchar_t hex[] = L"0123456789abcdef";
  std::wstring out = L"Local\\chvm-slot-proof-";
  for (const auto byte : n) {
    out += hex[byte >> 4];
    out += hex[byte & 15];
  }
  return out;
}

static void interrupt(const wchar_t* base, const wchar_t* ready_name) {
  const PrivateAcl acl;
  auto root = open_anchor(base);
  auto ancestor = directory(root.value, L"ancestor");
  auto store = directory(ancestor.value, L"private", true);
  check_private(store.value, acl, true);
  auto held = writer_lock(store.value, acl);
  checked(lock_now(held.value), "own child has exclusive writer lock");
  const auto old = latest(store.value, acl);
  auto piece = frame(old.record.sequence + 1, "interrupted");
  piece.resize(header_size + 2); // A valid-looking new header, incomplete payload and no digest.
  rewrite_slot(store.value, 1 - old.index, acl, piece);
  Handle ready(OpenEventW(EVENT_MODIFY_STATE, FALSE, ready_name));
  require(ready.value != nullptr, "open only fixture event", GetLastError());
  checked(SetEvent(ready.value), "announce partial flush while holding lock");
  Sleep(8000);
  throw Failure{"parent failed to stop its disposable writer", 0};
}

struct Child {
  Handle process, thread;
  Child(const std::wstring& base, const std::wstring& event) {
    wchar_t exe[MAX_PATH]{};
    const DWORD count = GetModuleFileNameW(nullptr, exe, MAX_PATH);
    require(count > 0 && count < MAX_PATH && base.find(L'"') == std::wstring::npos &&
            event.find(L'"') == std::wstring::npos, "bounded fixture launch metadata");
    std::wstring command = L"\"" + std::wstring(exe) + L"\" --child \"" +
      base + L"\" \"" + event + L"\"";
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION info{};
    checked(CreateProcessW(exe, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
      nullptr, base.c_str(), &si, &info), "launch owned inert fixture writer");
    process.value = info.hProcess;
    thread.value = info.hThread;
  }
  ~Child() {
    if (WaitForSingleObject(process.value, 0) == WAIT_TIMEOUT) {
      TerminateProcess(process.value, 17);
      WaitForSingleObject(process.value, 3000);
    }
  }
};

static void check_bounds(const std::wstring& private_path) {
  WIN32_FIND_DATAW entry{};
  const HANDLE list = FindFirstFileW((private_path + L"\\*").c_str(), &entry);
  require(list != INVALID_HANDLE_VALUE, "enumerate only owned literal slots", GetLastError());
  struct Cleanup { HANDLE value; ~Cleanup() { FindClose(value); } } close{list};
  unsigned observed = 0;
  do {
    const std::wstring_view name(entry.cFileName);
    if (name == L"." || name == L"..") continue;
    unsigned mask = 0;
    if (name == L"lock") mask = 1;
    if (name == L"slot-a") mask = 2;
    if (name == L"slot-b") mask = 4;
    require(mask && !(observed & mask) && entry.nFileSizeHigh == 0 &&
            !(entry.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) &&
            entry.nFileSizeLow <= (mask == 1 ? 0 : frame_bound),
            "fixed disk footprint and bounded files");
    observed |= mask;
  } while (FindNextFileW(list, &entry));
  require(GetLastError() == ERROR_NO_MORE_FILES && observed == 7,
          "only the lock and two fixed slots exist");
}

static void verify(const std::wstring& base) {
  PrivateAcl acl;
  SECURITY_ATTRIBUTES attrs{static_cast<DWORD>(sizeof(SECURITY_ATTRIBUTES)), acl.value, FALSE};
  const auto ancestor_path = base + L"\\ancestor";
  const auto private_path = ancestor_path + L"\\private";
  checked(CreateDirectoryW(ancestor_path.c_str(), &attrs), "create owned test ancestor");
  checked(CreateDirectoryW(private_path.c_str(), &attrs), "create owned test store");
  auto root = open_anchor(base.c_str());
  auto ancestor = directory(root.value, L"ancestor");
  auto store = directory(ancestor.value, L"private", true);
  check_private(ancestor.value, acl, true);
  check_private(store.value, acl, true);
  static_cast<void>(writer_lock(store.value, acl, nt_create));
  for (const auto leaf : names) {
    static_cast<void>(open_file(store.value, leaf, acl, FILE_WRITE_DATA, nt_create));
  }
  {
    auto own = writer_lock(store.value, acl);
    checked(lock_now(own.value), "lock while seeding test slots");
    rewrite_slot(store.value, 0, acl, frame(1, "older"));
    rewrite_slot(store.value, 1, acl, frame(2, "complete"));
    auto corrupt = frame(3, "full-length-but-corrupted");
    corrupt[header_size] ^= 1;
    rewrite_slot(store.value, 0, acl, corrupt);
    require(!read_slot(store.value, 0, acl), "reject same-length corrupt digest");
    const auto chosen = latest(store.value, acl);
    require(chosen.record.sequence == 2 && chosen.record.payload == "complete",
            "retain complete slot after digest corruption");
  }
  check_bounds(private_path);
  bool oversized_rejected = false;
  try { static_cast<void>(frame(3, std::string(payload_bound + 1, 'x'))); }
  catch (const Failure&) { oversized_rejected = true; }
  require(oversized_rejected, "oversized write rejected before opening an inactive slot");

  for (unsigned i = 0; i < 3; ++i) {
    const auto before = latest(store.value, acl);
    const auto event = event_name();
    Handle ready(CreateEventW(&attrs, TRUE, FALSE, event.c_str()));
    require(ready.value != nullptr && GetLastError() != ERROR_ALREADY_EXISTS,
            "create new fixture-only event");
    Child child(base, event);
    const HANDLE waitable[]{ready.value, child.process.value};
    require(WaitForMultipleObjects(2, waitable, FALSE, 5000) == WAIT_OBJECT_0 &&
            WaitForSingleObject(child.process.value, 0) == WAIT_TIMEOUT,
            "child reached durable partial-slot boundary and is still alive");
    require(!read_slot(store.value, 1 - before.index, acl), "partial slot independently rejected");
    const auto current = latest(store.value, acl);
    require(current.index == before.index && current.record.sequence == before.record.sequence &&
            current.record.payload == before.record.payload, "reader chooses old valid slot during write");
    check_bounds(private_path);
    auto rival = writer_lock(store.value, acl);
    const auto timer = GetTickCount64();
    const BOOL obtained = lock_now(rival.value);
    const DWORD busy_error = GetLastError();
    require(!obtained && busy_error == ERROR_LOCK_VIOLATION && GetTickCount64() - timer < 1000,
            "concurrent writer fails fast at same lock", busy_error);
    checked(TerminateProcess(child.process.value, 17), "stop exactly the fixture child");
    require(WaitForSingleObject(child.process.value, 3000) == WAIT_OBJECT_0,
            "fixture child stopped");
    const auto recovered = latest(store.value, acl);
    require(recovered.index == before.index && recovered.record.sequence == before.record.sequence &&
            recovered.record.payload == before.record.payload && !read_slot(store.value, 1 - before.index, acl),
            "interruption leaves previously complete bytes as the latest");
    checked(lock_now(rival.value), "writer lock released after child death");
    const uint64_t successor = before.record.sequence + 1;
    const std::string deterministic = i == 2 ? std::string(payload_bound, 'z') :
      "complete-" + std::to_string(successor);
    rewrite_slot(store.value, 1 - before.index, acl, frame(successor, deterministic));
    const auto published = latest(store.value, acl);
    require(published.index == 1 - before.index && published.record.sequence == successor &&
            published.record.payload == deterministic, "successor commits into previously inactive slot");
    const auto previous = read_slot(store.value, before.index, acl);
    require(previous && previous->sequence == before.record.sequence &&
            previous->payload == before.record.payload,
            "previous complete bytes not overwritten during successor commit");
    check_bounds(private_path);
  }
  std::cout << "Two-slot inert proof: same-length digest corruption rejected; three flushed partial intervals, "
    "competing writers and forced stops preserved prior readers; successor rotated within two bounded slots.\n";
}

int wmain(int argc, wchar_t** argv) {
  try {
    if (argc == 4 && std::wstring_view(argv[1]) == L"--child") interrupt(argv[2], argv[3]);
    else {
      require(argc == 2, "expected owned scratch directory");
      verify(argv[1]);
    }
    return 0;
  } catch (const Failure& e) {
    std::cerr << "Two-slot fixture failure: " << e.stage << " (" << e.code << ")\n";
    return 1;
  }
}
