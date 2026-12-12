// Native research only. Uses exclusively generated, disposable synthetic files.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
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
  const ACCESS_MASK access = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES |
    (writable ? FILE_ADD_FILE : 0);
  auto h = relative(parent, leaf, access, share_read_write, nt_open);
  require(same_volume(check_object(parent, true), check_object(h.value, true)),
          "reject cross-volume directory");
  return h;
}

static Handle create_file(HANDLE parent, const wchar_t* name, PrivateAcl& acl,
                          std::string_view value) {
  auto h = relative(parent, name, FILE_WRITE_DATA | FILE_READ_ATTRIBUTES | DELETE,
                    share_all, nt_create, acl.value);
  require(same_volume(check_object(parent, true), check_object(h.value, false, true)),
          "reject cross-volume stage");
  DWORD written = 0;
  checked(WriteFile(h.value, value.data(), static_cast<DWORD>(value.size()), &written, nullptr),
          "write bounded literal");
  require(written == value.size(), "write complete literal");
  checked(FlushFileBuffers(h.value), "flush stage");
  return h;
}

static std::string read_file(HANDLE parent, const wchar_t* name) {
  auto h = relative(parent, name, FILE_READ_DATA | FILE_READ_ATTRIBUTES, share_all, nt_open);
  require(same_volume(check_object(parent, true), check_object(h.value, false, true)),
          "reject cross-volume record");
  std::array<char, 32> bytes{};
  DWORD read = 0;
  checked(ReadFile(h.value, bytes.data(), static_cast<DWORD>(bytes.size()), &read, nullptr),
          "read bounded literal");
  require(read < bytes.size(), "bounded synthetic record size");
  return std::string(bytes.data(), read);
}

static void expect_rejection(void (*operation)(HANDLE), HANDLE parent,
                             const char* expected) {
  try { operation(parent); }
  catch (const Failure& status) {
    require(std::string_view(status.stage) == expected, "expected rejection reason", status.code);
    return;
  }
  throw Failure{"expected an unsafe fixture refusal", 0};
}

static Handle lock_handle(HANDLE private_dir) {
  auto h = relative(private_dir, L"lock", FILE_READ_DATA | FILE_WRITE_DATA |
    FILE_READ_ATTRIBUTES, share_read_write, nt_open);
  check_object(h.value, false, true);
  return h;
}
static BOOL lock_now(HANDLE lock) {
  OVERLAPPED range{};
  return LockFileEx(lock, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
    0, 1, 0, &range);
}

// Native FILE_RENAME_INFORMATION: a bare name with RootDirectory NULL
// means a simple rename in the source's directory. The fixture separately
// puts CWD in the control directory to catch any unintended interpretation.
struct NativeRename {
  BOOLEAN replace;
  HANDLE root;
  ULONG name_bytes;
  WCHAR name[1];
};
using SetInformation = NTSTATUS (NTAPI *)(HANDLE, PIO_STATUS_BLOCK, PVOID, ULONG, FILE_INFORMATION_CLASS);

static void install_stage(HANDLE stage) {
  constexpr wchar_t dest[] = L"record";
  constexpr size_t n = sizeof(dest) - sizeof(wchar_t);
  alignas(NativeRename) std::array<BYTE, sizeof(NativeRename) + sizeof(dest)> bytes{};
  auto* rename = reinterpret_cast<NativeRename*>(bytes.data());
  rename->replace = TRUE;
  rename->root = nullptr;
  rename->name_bytes = static_cast<ULONG>(n);
  memcpy(rename->name, dest, n);
  const auto address = GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile");
  require(address != nullptr, "native same-directory rename API");
  SetInformation call = nullptr;
  static_assert(sizeof(call) == sizeof(address));
  memcpy(&call, &address, sizeof(call));
  IO_STATUS_BLOCK result{};
  const auto status = call(stage, &result, rename, static_cast<ULONG>(bytes.size()),
    static_cast<FILE_INFORMATION_CLASS>(10)); // FileRenameInformation
  require(status >= 0, "atomic replacement by source handle and same-directory leaf",
          static_cast<DWORD>(status));
}

static Handle open_private(const wchar_t* base) {
  auto root = open_anchor(base);
  auto ancestor = directory(root.value, L"ancestor");
  return directory(ancestor.value, L"private", true);
}

static void interrupted_writer(const wchar_t* base) {
  auto store = open_private(base);
  auto lock = lock_handle(store.value);
  checked(lock_now(lock.value), "take child writer lock");
  PrivateAcl acl;
  auto partial = create_file(store.value, L"interrupted", acl, "known partial");
  auto ready = create_file(store.value, L"ready", acl, "ready");
  Sleep(8000);
  throw Failure{"test parent did not stop its child", 0};
}

struct Child {
  Handle process, thread;
  explicit Child(const std::wstring& base) {
    wchar_t exe[MAX_PATH]{};
    const DWORD got = GetModuleFileNameW(nullptr, exe, MAX_PATH);
    require(got > 0 && got < MAX_PATH && base.find(L'"') == std::wstring::npos,
            "quote owned executable and fixture");
    std::wstring cmd = L"\"" + std::wstring(exe) + L"\" --child \"" + base + L"\"";
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION info{};
    checked(CreateProcessW(exe, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
      nullptr, base.c_str(), &si, &info), "start isolated fixture writer");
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

static void verify(const std::wstring& base) {
  PrivateAcl acl;
  SECURITY_ATTRIBUTES attrs{static_cast<DWORD>(sizeof(SECURITY_ATTRIBUTES)), acl.value, FALSE};
  const auto ancestor_path = base + L"\\ancestor";
  const auto private_path = ancestor_path + L"\\private";
  const auto link_path = ancestor_path + L"\\reparse";
  const auto target_path = base + L"\\untouched";
  checked(CreateDirectoryW(ancestor_path.c_str(), &attrs), "create isolated ancestor");
  checked(CreateDirectoryW(private_path.c_str(), &attrs), "create isolated store");
  checked(CreateDirectoryW(target_path.c_str(), &attrs), "create link control target");

  auto root = open_anchor(base.c_str());
  auto ancestor = directory(root.value, L"ancestor");
  auto store = directory(ancestor.value, L"private", true);
  auto target = directory(root.value, L"untouched", true);
  static_cast<void>(create_file(target.value, L"record", acl, "target sentinel"));
  static_cast<void>(create_file(store.value, L"record", acl, "old complete"));
  static_cast<void>(create_file(store.value, L"lock", acl, ""));

  checked(CreateSymbolicLinkW(link_path.c_str(), target_path.c_str(),
                              SYMBOLIC_LINK_FLAG_DIRECTORY), "create isolated directory link");
  expect_rejection([](HANDLE h) { static_cast<void>(directory(h, L"reparse")); },
                   ancestor.value, "reject reparse object");
  require(read_file(target.value, L"record") == "target sentinel", "link target untouched");
  checked(CreateHardLinkW((private_path + L"\\record-hardlink").c_str(),
                          (private_path + L"\\record").c_str(), nullptr), "create isolated hardlink");
  expect_rejection([](HANDLE h) { static_cast<void>(read_file(h, L"record")); },
                   store.value, "reject multiply-linked record");
  checked(DeleteFileW((private_path + L"\\record-hardlink").c_str()), "remove only fixture alias");

  const BOOL moved = MoveFileExW(ancestor_path.c_str(), (base + L"\\unexpected-move").c_str(), 0);
  const DWORD move_error = GetLastError();
  require(!moved && (move_error == ERROR_SHARING_VIOLATION || move_error == ERROR_ACCESS_DENIED),
          "held ancestor denies reparent", move_error);
  require(read_file(store.value, L"record") == "old complete", "held store still addresses old data");

  Child child(base);
  const ULONGLONG deadline = GetTickCount64() + 5000;
  while (GetFileAttributesW((private_path + L"\\ready").c_str()) == INVALID_FILE_ATTRIBUTES) {
    require(WaitForSingleObject(child.process.value, 0) == WAIT_TIMEOUT &&
            GetTickCount64() < deadline, "child stages while holding the lock");
    Sleep(20);
  }
  require(read_file(store.value, L"record") == "old complete", "old committed bytes before kill");
  auto rival = lock_handle(store.value);
  const ULONGLONG before = GetTickCount64();
  const BOOL acquired = lock_now(rival.value);
  const DWORD contention = GetLastError();
  require(!acquired && contention == ERROR_LOCK_VIOLATION && GetTickCount64() - before < 1000,
          "live child excludes another writer without waiting", contention);
  checked(TerminateProcess(child.process.value, 17), "stop owned synthetic writer");
  require(WaitForSingleObject(child.process.value, 3000) == WAIT_OBJECT_0,
          "owned child stopped");
  require(read_file(store.value, L"record") == "old complete", "old complete bytes survive kill");
  require(read_file(store.value, L"interrupted") == "known partial", "unrelated stage unchanged");
  checked(lock_now(rival.value), "new writer acquires released lock");
  auto complete = create_file(store.value, L"complete-stage", acl, "new complete");
  require(read_file(store.value, L"record") == "old complete", "old bytes until commit");
  checked(SetCurrentDirectoryW(target_path.c_str()), "select unrelated synthetic working directory");
  install_stage(complete.value);
  checked(SetCurrentDirectoryW(base.c_str()), "restore fixture working directory");
  require(read_file(store.value, L"record") == "new complete", "atomically published new bytes");
  require(read_file(target.value, L"record") == "target sentinel", "control never altered");
  require(read_file(store.value, L"interrupted") == "known partial", "no destructive recovery");
  std::cout << "Opened ancestor held; junction/symlink object and hardlink refused; "
    "contention fail-fast; kill preserved old bytes; relative replacement published exact new bytes.\n";
}

int wmain(int argc, wchar_t** argv) {
  try {
    if (argc == 3 && std::wstring_view(argv[1]) == L"--child") interrupted_writer(argv[2]);
    else {
      require(argc == 2, "expected owned scratch directory");
      verify(argv[1]);
    }
    return 0;
  } catch (const Failure& error) {
    std::cerr << "Fixture failure: " << error.stage << " (" << error.code << ")\n";
    return 1;
  }
}
