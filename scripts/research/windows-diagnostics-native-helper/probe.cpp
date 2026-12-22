// Research-only native feedback helper. No production package or user data.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <shlobj.h>
#include <vector>
#include <utility>
#include <optional>
#include <cstdint>
#include <limits>
#include <objbase.h>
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
                       ULONG shares, ULONG disposition, PSECURITY_DESCRIPTOR acl = nullptr, bool create_directory = false) {
  const size_t count = std::wcslen(leaf);
  require(count > 0 && count <= 200 && std::wcspbrk(leaf, L"/\\:") == nullptr &&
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
    FILE_ATTRIBUTE_NORMAL, shares, disposition, nt_sync_noalert | nt_open_reparse | (create_directory ? 0x1 : 0),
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


struct OwnedLocal {
  HLOCAL value = nullptr;
  ~OwnedLocal() { if (value) LocalFree(value); }
};

struct Security {
  PSECURITY_DESCRIPTOR value = nullptr;
  PACL dacl = nullptr;
  PSID owner = nullptr;
  explicit Security(HANDLE h) {
    const DWORD status = GetSecurityInfo(h, SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, nullptr, &dacl, nullptr, &value);
    require(status == ERROR_SUCCESS, "read opened ancestor security", status);
  }
  Security(const Security&) = delete;
  Security& operator=(const Security&) = delete;
  ~Security() { if (value) LocalFree(value); }
};

static std::wstring token_sid(HANDLE token) {
  alignas(TOKEN_USER) std::array<BYTE, 8192> bytes{};
  DWORD n = 0;
  checked(GetTokenInformation(token, TokenUser, bytes.data(),
    static_cast<DWORD>(bytes.size()), &n), "bounded process owner token");
  const auto* user = reinterpret_cast<const TOKEN_USER*>(bytes.data());
  LPWSTR literal = nullptr;
  checked(ConvertSidToStringSidW(user->User.Sid, &literal), "encode owner SID");
  const std::wstring result(literal);
  LocalFree(literal);
  return result;
}

static bool trusted(PSID sid, PSID owner) {
  return EqualSid(sid, owner) || IsWellKnownSid(sid, WinLocalSystemSid) ||
    IsWellKnownSid(sid, WinBuiltinAdministratorsSid);
}

static const char* exact_windows_modules_installer(PSID owner) {
  if (!owner || !IsValidSid(owner)) return "no-valid-owner";
  std::array<wchar_t, MAX_COMPUTERNAME_LENGTH + 1> computer{};
  DWORD computer_length = static_cast<DWORD>(computer.size());
  checked(GetComputerNameW(computer.data(), &computer_length), "local machine name");
  alignas(DWORD) std::array<BYTE, SECURITY_MAX_SID_SIZE> value{};
  std::array<wchar_t, 32> domain{};
  DWORD value_bytes = static_cast<DWORD>(value.size());
  DWORD domain_chars = static_cast<DWORD>(domain.size());
  SID_NAME_USE type{};
  constexpr wchar_t service[] = L"NT SERVICE\\TrustedInstaller";
  const BOOL found = LookupAccountNameW(computer.data(), service, value.data(),
    &value_bytes, domain.data(), &domain_chars, &type);
  if (!found || !IsValidSid(value.data()) ||
      CompareStringOrdinal(domain.data(), -1, L"NT SERVICE", -1, TRUE) != CSTR_EQUAL)
    return "local-lookup-unavailable";
  const SID_IDENTIFIER_AUTHORITY nt = SECURITY_NT_AUTHORITY;
  // S-1-5-80 is the service SID authority; only the exact resolved service
  // identity is compared, not an allowlist of all service SIDs.
  if (memcmp(GetSidIdentifierAuthority(value.data()), &nt, sizeof(nt)) != 0 ||
      *GetSidSubAuthorityCount(value.data()) < 1 ||
      *GetSidSubAuthority(value.data(), 0) != 80) return "not-service-authority";
  return EqualSid(owner, value.data()) ? "equal" : "different";
}
static bool adequate(HANDLE handle, PSID owner, bool final_parent, size_t depth) {
  Security security(handle);
  const bool owner_in_policy = depth == 0
    ? std::string_view(exact_windows_modules_installer(security.owner)) == "equal"
    : security.owner && IsValidSid(security.owner) && trusted(security.owner, owner);
  if (!owner_in_policy) {
    return false;
  }
  if (!security.dacl || !IsValidAcl(security.dacl) || security.dacl->AceCount > 96) {
    return false;
  }
  constexpr DWORD security_changes = WRITE_DAC | WRITE_OWNER | GENERIC_ALL | MAXIMUM_ALLOWED;
  constexpr DWORD replacement = DELETE | FILE_DELETE_CHILD;
  constexpr DWORD metadata = FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | GENERIC_WRITE;
  constexpr DWORD create_children = FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
  const DWORD risky = security_changes | replacement | metadata |
    (final_parent ? create_children : 0);
  bool accepted = true;
  for (DWORD i = 0; i < security.dacl->AceCount; ++i) {
    void* raw = nullptr;
    if (!GetAce(security.dacl, i, &raw) || !raw) {
      return false;
    }
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceFlags & INHERIT_ONLY_ACE) continue;
    if ((header->AceType != ACCESS_ALLOWED_ACE_TYPE &&
         header->AceType != ACCESS_DENIED_ACE_TYPE) ||
        header->AceSize < sizeof(ACCESS_ALLOWED_ACE)) {
      return false;
    }
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    if (!IsValidSid(sid)) return false;
    if (header->AceType == ACCESS_ALLOWED_ACE_TYPE && !trusted(sid, owner) &&
        (ace->Mask & risky)) {
      accepted = false;
    }
  }
  return owner_in_policy && accepted;
}

static void check_private(HANDLE handle, PSID owner) {
  Security security(handle);
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  require(security.owner && IsValidSid(security.owner) && EqualSid(security.owner, owner) &&
    security.dacl && IsValidAcl(security.dacl) && security.dacl->AceCount == 2 &&
    GetSecurityDescriptorControl(security.value, &control, &revision) &&
    (control & SE_DACL_PROTECTED), "fresh child has protected owner DACL");
  bool found_owner = false, found_system = false;
  for (DWORD i = 0; i < security.dacl->AceCount; ++i) {
    void* raw = nullptr;
    require(GetAce(security.dacl, i, &raw) && raw, "read child ACE");
    const auto* h = static_cast<const ACE_HEADER*>(raw);
    require(h->AceType == ACCESS_ALLOWED_ACE_TYPE && h->AceFlags == 0 &&
            h->AceSize >= sizeof(ACCESS_ALLOWED_ACE), "plain protected child ACE");
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    require(IsValidSid(sid) && ace->Mask == FILE_ALL_ACCESS, "exact private ACE mask");
    if (!found_owner && EqualSid(sid, owner)) found_owner = true;
    else if (!found_system && IsWellKnownSid(sid, WinLocalSystemSid)) found_system = true;
    else throw Failure{"unexpected private ACE identity", 0};
  }
  require(found_owner && found_system, "only owner and SYSTEM accepted");
}

static std::wstring new_leaf() {
  std::array<UCHAR, 16> bytes{};
  require(BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()),
    BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0, "fixture-only random name");
  constexpr wchar_t hex[] = L"0123456789abcdef";
  std::wstring name = L"chvm-diag-";
  for (const auto b : bytes) {
    name += hex[b >> 4];
    name += hex[b & 15];
  }
  return name;
}

static std::wstring profile_local() {
  PWSTR value = nullptr;
  const HRESULT status = SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &value);
  if (FAILED(status) || !value) {
    CoTaskMemFree(value);
    throw Failure{"resolve stock LocalAppData", static_cast<DWORD>(status)};
  }
  const std::wstring result(value);
  CoTaskMemFree(value);
  require(result.size() >= 6 && result.size() <= 1000 && result[1] == L':' &&
    result[2] == L'\\' && result.find(L'/') == std::wstring::npos &&
    result.back() != L'\\', "absolute drive-qualified stock location");
  return result;
}

static std::vector<Handle> open_path(const std::wstring& path, PSID owner, bool& admitted) {
  const std::wstring root = path.substr(0, 3);
  require(GetDriveTypeW(root.c_str()) == DRIVE_FIXED, "fixed drive");
  const ACCESS_MASK read_directory = FILE_LIST_DIRECTORY | FILE_TRAVERSE |
    FILE_READ_ATTRIBUTES | READ_CONTROL;
  std::vector<Handle> held;
  held.reserve(20);
  held.emplace_back(CreateFileW(root.c_str(), read_directory, share_read_write,
    nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  require(held.back().value != INVALID_HANDLE_VALUE, "open system drive anchor", GetLastError());
  const auto anchor = check_object(held.back().value, true);
  DWORD flags = 0;
  wchar_t fs[16]{};
  checked(GetVolumeInformationByHandleW(held.back().value, nullptr, 0, nullptr, nullptr,
    &flags, fs, 16), "identify stock opened volume");
  require((flags & FILE_PERSISTENT_ACLS) && std::wstring_view(fs) == L"NTFS",
          "stock root uses persistent-ACL NTFS");
  admitted = adequate(held.back().value, owner, false, 0);
  size_t start = 3;
  while (start < path.size()) {
    const size_t split = path.find(L'\\', start);
    const bool final = split == std::wstring::npos;
    const auto leaf = path.substr(start, final ? path.size() - start : split - start);
    require(held.size() < 20 && !leaf.empty() && leaf.back() != L'.' && leaf.back() != L' ',
            "bounded ordinary ancestor");
    auto next = relative(held.back().value, leaf.c_str(),
      read_directory, share_read_write, nt_open);
    require(same_volume(anchor, check_object(next.value, true)), "reject cross-volume ancestor");
    if (!adequate(next.value, owner, final, held.size())) admitted = false;
    held.push_back(std::move(next));
    if (final) break;
    start = split + 1;
  }
  require(held.size() >= 2, "stock path is not the drive root");
  return held;
}


using Bytes = std::vector<UCHAR>;
constexpr size_t row_size = 5;
constexpr size_t payload_bound = 8 * row_size;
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


static constexpr std::array<const wchar_t*,2> leaves{L"slot-a", L"slot-b"};

static bool fixture_leaf(std::wstring_view name) {
  constexpr std::wstring_view start = L"chvm-diag-";
  if (name.size() != start.size() + 32 || name.substr(0, start.size()) != start) return false;
  for (wchar_t ch : name.substr(start.size()))
    if (!((ch >= L'0' && ch <= L'9') || (ch >= L'a' && ch <= L'f'))) return false;
  return true;
}

struct Owner {
  OwnedLocal sid;
  OwnedLocal sd;
  Owner() {
    Handle token;
    checked(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "process token");
    const auto literal = token_sid(token.value);
    PSID copy = nullptr;
    checked(ConvertStringSidToSidW(literal.c_str(), &copy), "exact account SID");
    sid.value = copy;
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    const auto rule = L"O:" + literal + L"D:P(A;;FA;;;SY)(A;;FA;;;" + literal + L")";
    checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(rule.c_str(),
      SDDL_REVISION_1, &descriptor, nullptr), "fixture descriptor");
    sd.value = descriptor;
  }
};

static std::vector<Handle> admitted_chain(const std::wstring& path, PSID sid) {
  bool admitted = false;
  auto chain = open_path(path, sid, admitted);
  require(admitted, "refuse Windows stock admission before file I/O");
  return chain;
}

struct Location {
  Owner owner;
  std::wstring path = profile_local();
  std::vector<Handle> chain = admitted_chain(path, owner.sid.value);
  const HANDLE parent = chain.back().value;
  Handle open_child(const wchar_t* name) const {
    require(fixture_leaf(name), "not a reserved fixture identifier");
    auto folder = relative(parent, name, FILE_READ_ATTRIBUTES | READ_CONTROL | FILE_LIST_DIRECTORY |
      FILE_TRAVERSE, share_read_write, nt_open);
    require(same_volume(check_object(parent, true), check_object(folder.value, true)),
            "store stays on same held NTFS volume");
    check_private(folder.value, owner.sid.value);
    return folder;
  }
  Handle create_child(const wchar_t* name) const {
    require(fixture_leaf(name), "invalid generated fixture identifier");
    const auto leaf = path.substr(path.find_last_of(L'\\') + 1);
    auto right = relative(chain.at(chain.size() - 2).value, leaf.c_str(),
      FILE_READ_ATTRIBUTES | FILE_TRAVERSE | FILE_ADD_SUBDIRECTORY, share_read_write, nt_open);
    const auto expected = check_object(parent, true), found = check_object(right.value, true);
    require(same_volume(expected, found) &&
      memcmp(&expected.FileId, &found.FileId, sizeof(found.FileId)) == 0,
      "creation parent must still be the exact held directory");
    auto folder = relative(right.value, name, FILE_READ_ATTRIBUTES | READ_CONTROL | DELETE |
      FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_ADD_FILE, share_read_write, nt_create,
      owner.sd.value, true);
    require(same_volume(expected, check_object(folder.value, true)), "new child same volume");
    check_private(folder.value, owner.sid.value);
    return folder;
  }
};

static Handle local_file(HANDLE store, const wchar_t* name, const Owner& owner,
                         ACCESS_MASK access, ULONG disposition = nt_open,
                         ULONG shares = share_all) {
  auto h = relative(store, name, access | FILE_READ_ATTRIBUTES | READ_CONTROL, shares,
    disposition, disposition == nt_create ? owner.sd.value : nullptr);
  require(same_volume(check_object(store, true), check_object(h.value, false, true)),
          "refuse separate volume or non-regular file");
  check_private(h.value, owner.sid.value);
  return h;
}

static void delete_created(HANDLE h) {
  FILE_DISPOSITION_INFO remove{TRUE};
  checked(SetFileInformationByHandle(h, FileDispositionInfo, &remove,
    static_cast<DWORD>(sizeof(remove))), "remove owned fixture by handle");
}

static void setup_fixture() {
  Location location;
  const auto name = new_leaf();
  auto folder = location.create_child(name.c_str());
  std::array<const wchar_t*,3> reserved{L"lock",leaves[0],leaves[1]};
  size_t created = 0;
  try {
    for (const auto item : reserved) {
      static_cast<void>(local_file(folder.value, item, location.owner, FILE_WRITE_DATA, nt_create));
      ++created;
    }
  } catch (...) {
    // Never seek or delete an unknown/pre-existing object after a refusal.
    while (created) {
      --created;
      auto owned = local_file(folder.value, reserved[created], location.owner, DELETE);
      delete_created(owned.value);
    }
    delete_created(folder.value);
    throw;
  }
  // Synthetic identifier only. Normal IPC never returns any identifier/path.
  std::wcout << name << L"\n";
}

static void remove_fixture(const wchar_t* name) {
  require(fixture_leaf(name), "not an owned fixture identifier");
  Location location;
  auto folder = relative(location.parent, name, FILE_READ_ATTRIBUTES | READ_CONTROL |
    DELETE | FILE_LIST_DIRECTORY | FILE_TRAVERSE, share_read_write, nt_open);
  check_object(folder.value, true);
  check_private(folder.value, location.owner.sid.value);
  constexpr std::array<const wchar_t*,3> reserved{L"lock", leaves[0], leaves[1]};
  for (const auto item : reserved) {
    auto owned = local_file(folder.value, item, location.owner, DELETE);
    delete_created(owned.value);
  }
  delete_created(folder.value);
}

static bool row_allowed(const UCHAR* value) {
  const unsigned command = value[0], outcome = value[1], error = value[4];
  const unsigned bucket = static_cast<unsigned>(value[2]) | (static_cast<unsigned>(value[3]) << 8);
  return (command == 1 || command == 2) && outcome <= 1 && bucket <= 3000 &&
    ((outcome == 0 && error == 0) || (outcome == 1 && (error == 1 || error == 2)));
}

struct Slot {
  bool empty;
  std::optional<Record> complete;
};

static Slot read_slot(HANDLE store, size_t index, const Owner& owner) {
  auto h = local_file(store, leaves.at(index), owner, FILE_READ_DATA);
  Bytes raw(frame_bound + 1);
  DWORD fetched = 0;
  checked(ReadFile(h.value, raw.data(), static_cast<DWORD>(raw.size()), &fetched, nullptr),
          "read bounded slot");
  raw.resize(fetched);
  auto record = parse(raw);
  if (record) {
    const auto& payload = record->payload;
    if (payload.size() % row_size != 0) record.reset();
    else for (size_t off = 0; off < payload.size(); off += row_size) {
      if (!row_allowed(reinterpret_cast<const UCHAR*>(payload.data()) + off)) {
        record.reset();
        break;
      }
    }
  }
  return {raw.empty(),std::move(record)};
}

struct Choice { size_t index; uint64_t sequence; std::string payload; };
static Choice latest(HANDLE store, const Owner& owner) {
  const auto l = read_slot(store, 0, owner), r = read_slot(store, 1, owner);
  if (!l.complete && !r.complete) {
    require(l.empty && r.empty, "no valid frame in nonempty fixture");
    return {1, 0, {}};
  }
  require(!(l.complete && r.complete && l.complete->sequence == r.complete->sequence),
          "refuse ambiguous equal generations");
  if (l.complete && (!r.complete || l.complete->sequence > r.complete->sequence))
    return {0, l.complete->sequence, l.complete->payload};
  return {1, r.complete->sequence, r.complete->payload};
}

static BOOL lock_now(HANDLE lock) {
  OVERLAPPED range{};
  return LockFileEx(lock, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                   0, 1, 0, &range);
}
static Handle writer_handle(HANDLE store, const Owner& owner) {
  return local_file(store, L"lock", owner, FILE_READ_DATA | FILE_WRITE_DATA, nt_open, share_read_write);
}

static void rewrite(HANDLE store, size_t index, const Owner& owner, const Bytes& raw) {
  require(raw.size() <= frame_bound, "payload exceeds fixed slot");
  auto h = local_file(store, leaves.at(index), owner, FILE_WRITE_DATA);
  const LARGE_INTEGER start{};
  checked(SetFilePointerEx(h.value, start, nullptr, FILE_BEGIN), "seek only inactive slot");
  checked(SetEndOfFile(h.value), "truncate only inactive slot");
  DWORD count = 0;
  checked(WriteFile(h.value, raw.data(), static_cast<DWORD>(raw.size()), &count, nullptr),
          "write bounded frame");
  require(count == raw.size(), "complete output frame");
  checked(FlushFileBuffers(h.value), "flush bounded frame");
}

constexpr size_t request_size = 10;
constexpr size_t reply_size = 5 + payload_bound;
constexpr DWORD input_deadline_ms = 200;
constexpr DWORD outer_deadline_ms = 1500;
enum class Status : UCHAR { ok = 0, malformed = 1, stalled = 2, busy = 3, refused = 4 };
using Request = std::array<UCHAR, request_size>;
using Reply = std::array<UCHAR, reply_size>;

static Reply reply(Status code, const std::string& rows = {}) {
  Reply out{};
  out[0] = 'C'; out[1] = 'H'; out[2] = 1; out[3] = static_cast<UCHAR>(code);
  require(rows.size() <= payload_bound && rows.size() % row_size == 0, "return bounded rows");
  out[4] = static_cast<UCHAR>(rows.size() / row_size);
  if (!rows.empty()) memcpy(out.data()+5, rows.data(), rows.size());
  return out;
}

static Status request(HANDLE from, Request& exact) {
  std::array<UCHAR, request_size + 1> bytes{};
  size_t consumed = 0;
  const ULONGLONG deadline = GetTickCount64() + input_deadline_ms;
  for (;;) {
    if (GetTickCount64() >= deadline) return Status::stalled;
    DWORD available = 0;
    if (!PeekNamedPipe(from, nullptr, 0, nullptr, &available, nullptr)) {
      const auto err = GetLastError();
      if (err != ERROR_BROKEN_PIPE && err != ERROR_PIPE_NOT_CONNECTED) return Status::malformed;
      if (consumed != request_size) return Status::malformed;
      memcpy(exact.data(), bytes.data(), exact.size());
      break;
    }
    if (available == 0) { Sleep(1); continue; }
    const DWORD room = static_cast<DWORD>(bytes.size() - consumed);
    DWORD read = 0;
    if (!ReadFile(from, bytes.data() + consumed, available < room ? available : room, &read, nullptr))
      return Status::malformed;
    consumed += read;
    if (consumed > request_size) return Status::malformed;
  }
  if (exact[0] != 'C' || exact[1] != 'H' || exact[2] != 1 || exact[9] != 0) return Status::malformed;
  if (exact[3] == 1) {
    for (size_t i = 4; i < request_size; ++i) if (exact[i] != 0) return Status::malformed;
    return Status::ok;
  }
  return exact[3] == 2 && row_allowed(exact.data()+4) ? Status::ok : Status::malformed;
}

static Reply operation(const wchar_t* name, const Request& packet) {
  require(fixture_leaf(name), "unrecognized test fixture identifier");
  Location location;
  auto directory = location.open_child(name);
  if (packet[3] == 1) return reply(Status::ok, latest(directory.value, location.owner).payload);
  auto lock = writer_handle(directory.value, location.owner);
  if (!lock_now(lock.value)) {
    const DWORD n = GetLastError();
    return reply(n == ERROR_LOCK_VIOLATION ? Status::busy : Status::refused);
  }
  const auto last = latest(directory.value, location.owner);
  require(last.sequence < (std::numeric_limits<uint64_t>::max)(), "generation exhausted");
  std::string updated(last.payload);
  if (updated.size() == payload_bound) updated.erase(0, row_size);
  updated.append(reinterpret_cast<const char*>(packet.data()+4), row_size);
  rewrite(directory.value, 1-last.index, location.owner, frame(last.sequence + 1, updated));
  return reply(Status::ok);
}

static DWORD WINAPI watchdog(LPVOID event) {
  if (WaitForSingleObject(static_cast<HANDLE>(event), outer_deadline_ms) != WAIT_OBJECT_0)
    TerminateProcess(GetCurrentProcess(), 124);
  return 0;
}

static int ipc(const wchar_t* name) {
  const HANDLE in = GetStdHandle(STD_INPUT_HANDLE), out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (GetFileType(in) != FILE_TYPE_PIPE || GetFileType(out) != FILE_TYPE_PIPE) return 2;
  Handle done(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!done.value) return 2;
  Handle timer(CreateThread(nullptr, 0, watchdog, done.value, 0, nullptr));
  if (!timer.value) return 2;
  Request packet{};
  const auto parsed = request(in, packet);
  Reply message = reply(parsed);
  if (parsed == Status::ok) {
    try { message = operation(name, packet); }
    catch (...) { message = reply(Status::refused); }
  }
  DWORD sent = 0;
  const BOOL written = WriteFile(out, message.data(), static_cast<DWORD>(message.size()), &sent, nullptr);
  SetEvent(done.value);
  WaitForSingleObject(timer.value, INFINITE);
  return written && sent == message.size() ? 0 : 2;
}

static void fixture_interrupt(const wchar_t* name) {
  Location location;
  auto folder = location.open_child(name);
  auto lock = writer_handle(folder.value, location.owner);
  checked(lock_now(lock.value), "hold fixture writer lock");
  const auto previous = latest(folder.value, location.owner);
  require(previous.sequence > 0 && previous.sequence < (std::numeric_limits<uint64_t>::max)(),
          "fixture seed must exist");
  const std::array<UCHAR,row_size> inert{2,1,17,0,2};
  auto torn = frame(previous.sequence + 1,
    std::string(reinterpret_cast<const char*>(inert.data()), inert.size()));
  torn.resize(header_size + 2);
  rewrite(folder.value, 1-previous.index, location.owner, torn);
  std::cout << "ready\n" << std::flush;
  Sleep(8000);
  throw Failure{"fixture parent must stop its child", 0};
}

// Admit only native AMD64 matching this exact unprivileged research lane.
static bool native_amd64() {
#if defined(_M_X64)
  using Query = BOOL (WINAPI *)(HANDLE, USHORT*, USHORT*);
  const auto symbol = GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "IsWow64Process2");
  if (!symbol) return false;
  Query query = nullptr;
  static_assert(sizeof(query) == sizeof(symbol));
  memcpy(&query, &symbol, sizeof(query));
  USHORT process = 0, machine = 0;
  return query(GetCurrentProcess(), &process, &machine) &&
    process == IMAGE_FILE_MACHINE_UNKNOWN && machine == IMAGE_FILE_MACHINE_AMD64;
#else
  return false;
#endif
}

int wmain(int count, wchar_t** values) {
  if (!native_amd64()) return 2;
  try {
    if (count == 3 && std::wstring_view(values[1]) == L"--ipc") return ipc(values[2]);
    if (count == 2 && std::wstring_view(values[1]) == L"--make-fixture") setup_fixture();
    else if (count == 3 && std::wstring_view(values[1]) == L"--drop-fixture") remove_fixture(values[2]);
    else if (count == 3 && std::wstring_view(values[1]) == L"--fixture-interrupt") fixture_interrupt(values[2]);
    else return 2;
    return 0;
  } catch (const Failure& failure) {
    // Test setup/teardown diagnostics print fixed stage labels, not identifiers or path.
    std::cerr << failure.stage << " (" << failure.code << ")\n";
    return 1;
  }
}
