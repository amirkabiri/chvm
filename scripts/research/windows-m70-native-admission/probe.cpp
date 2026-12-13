// Test-only native Windows x64 Chromium 70 path/manifest qualification. Never starts Chromium.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <shlobj.h>
#include <vector>
#include <utility>
#include <objbase.h>
#include <winternl.h>
#include <array>
#include <cstddef>
#include <cstring>
#include <cwchar>
#include <iostream>
#include <string>
#include <string_view>
#include <chrono>
#include <iterator>
#include <set>
#include <cstdio>
#include <cstdint>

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
                       ULONG shares, ULONG disposition, PSECURITY_DESCRIPTOR acl = nullptr, bool create_directory = false, ULONG extra_flags = 0) {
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
    FILE_ATTRIBUTE_NORMAL, shares, disposition, nt_sync_noalert | nt_open_reparse | (create_directory ? 0x1 : 0) | extra_flags,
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
    PSID group = nullptr;
    const DWORD status = GetSecurityInfo(h, SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, &group, &dacl, nullptr, &value);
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
static const char* role(PSID sid) {
  if (IsWellKnownSid(sid, WinAuthenticatedUserSid)) return "authenticated-users";
  if (IsWellKnownSid(sid, WinBuiltinUsersSid)) return "builtin-users";
  if (IsWellKnownSid(sid, WinWorldSid)) return "everyone";
  return "outside-trust-set";
}

static bool adequate(HANDLE handle, PSID owner, bool final_parent, size_t depth) {
  Security security(handle);
  const bool owner_in_policy = depth == 0
    ? std::string_view(exact_windows_modules_installer(security.owner)) == "equal"
    : security.owner && IsValidSid(security.owner) && trusted(security.owner, owner);
  if (!owner_in_policy) {
    std::cout << "Owner refused at depth " << depth << ".\n";
    return false;
  }
  if (!security.dacl || !IsValidAcl(security.dacl) || security.dacl->AceCount > 96) {
    std::cout << "Refused depth " << depth << ": invalid or unbounded DACL.\n";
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
      std::cout << "Refused depth " << depth << ": unreadable ACE.\n";
      return false;
    }
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceFlags & INHERIT_ONLY_ACE) continue;
    if ((header->AceType != ACCESS_ALLOWED_ACE_TYPE &&
         header->AceType != ACCESS_DENIED_ACE_TYPE) ||
        header->AceSize < sizeof(ACCESS_ALLOWED_ACE)) {
      std::cout << "Refused depth " << depth << ": unsupported effective ACE shape.\n";
      return false;
    }
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    PSID sid = &ace->SidStart;
    if (!IsValidSid(sid)) return false;
    if (header->AceType == ACCESS_ALLOWED_ACE_TYPE && !trusted(sid, owner) &&
        (ace->Mask & risky)) {
      if (accepted) std::cout << "Refused depth " << depth << ": " << role(sid)
        << " allow category; security=" << ((ace->Mask & security_changes) != 0)
        << " replacement=" << ((ace->Mask & replacement) != 0)
        << " metadata=" << ((ace->Mask & metadata) != 0)
        << " creation=" << ((ace->Mask & create_children) != 0) << "\n";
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
    require(h->AceType == ACCESS_ALLOWED_ACE_TYPE &&
            h->AceFlags == (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) &&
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
  std::wstring name = L"isolated-m70-";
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


struct RuntimeFile { const wchar_t* name; std::uint64_t size; const char* sha; };
#include "inventory.generated.h"

static constexpr DWORD rd_dir = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | READ_CONTROL;
static constexpr DWORD rd_file = FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL;
static constexpr ULONG delete_on_close = 0x00001000;
static bool same_identity(const FILE_ID_INFO& a, const FILE_ID_INFO& b) {
  return same_volume(a, b) && std::memcmp(&a.FileId, &b.FileId, sizeof(a.FileId)) == 0;
}

static std::wstring env(const wchar_t* name) {
  wchar_t buffer[260]{};
  const auto length = GetEnvironmentVariableW(name, buffer, static_cast<DWORD>(std::size(buffer)));
  require(length > 0 && length < std::size(buffer), "required fixture environment");
  return std::wstring(buffer, length);
}

static bool fixture_name(std::wstring_view leaf) {
  constexpr std::wstring_view prefix = L"chvm-m70-handle-";
  if (!leaf.starts_with(prefix) || leaf.size() != prefix.size() + 32) return false;
  for (const auto c : leaf.substr(prefix.size()))
    if (!(c >= L'0' && c <= L'9') && !(c >= L'a' && c <= L'f')) return false;
  return true;
}

static void private_inherited(HANDLE file, PSID owner) {
  Security sec(file);
  require(sec.owner && IsValidSid(sec.owner) && trusted(sec.owner, owner) &&
          sec.dacl && IsValidAcl(sec.dacl) && sec.dacl->AceCount <= 96,
          "runtime object has trusted owner and bounded DACL");
  bool caller_full = false;
  for (DWORD i = 0; i < sec.dacl->AceCount; ++i) {
    void* raw = nullptr;
    require(GetAce(sec.dacl, i, &raw) && raw, "read bounded runtime ACE");
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    if (header->AceFlags & INHERIT_ONLY_ACE) continue;
    require((header->AceType == ACCESS_ALLOWED_ACE_TYPE || header->AceType == ACCESS_DENIED_ACE_TYPE) &&
            header->AceSize >= sizeof(ACCESS_ALLOWED_ACE), "known runtime ACE shape");
    const auto* ace = static_cast<const ACCESS_ALLOWED_ACE*>(raw);
    PSID identity = const_cast<DWORD*>(&ace->SidStart);
    require(IsValidSid(identity), "valid runtime ACE identity");
    if (header->AceType != ACCESS_ALLOWED_ACE_TYPE) continue;
    require(trusted(identity, owner), "foreign runtime or profile grant");
    if (EqualSid(identity, owner) && (ace->Mask & FILE_ALL_ACCESS) == FILE_ALL_ACCESS) caller_full = true;
  }
  require(caller_full, "caller has private managed runtime access");
}

static Handle admitted_directory(HANDLE parent, const std::wstring& name, PSID owner,
                                  const FILE_ID_INFO& volume) {
  auto child = relative(parent, name.c_str(), rd_dir, share_read_write, nt_open);
  require(same_volume(volume, check_object(child.value, true)), "same-volume direct runtime directory");
  private_inherited(child.value, owner);
  return child;
}

static std::pair<std::wstring,std::wstring> split(const wchar_t* relative_path) {
  const std::wstring path(relative_path);
  const auto sep = path.find(L'/');
  if (sep == std::wstring::npos) return {L"", path};
  require(path.find(L'/', sep + 1) == std::wstring::npos, "compiled fixture depth cap");
  return {path.substr(0, sep), path.substr(sep + 1)};
}

// Scan only the already-held directory, and stop on the first extra entry.
static void exact_names(HANDLE dir, std::set<std::wstring> expected) {
  alignas(FILE_FULL_DIR_INFO) std::array<BYTE,16384> bytes{};
  constexpr size_t field = offsetof(FILE_FULL_DIR_INFO, FileName);
  bool first = true;
  size_t scanned = 0;
  while (true) {
    const auto kind = first ? FileFullDirectoryRestartInfo : FileFullDirectoryInfo;
    first = false;
    if (!GetFileInformationByHandleEx(dir, kind, bytes.data(), static_cast<DWORD>(bytes.size()))) {
      const DWORD code = GetLastError();
      require(code == ERROR_NO_MORE_FILES, "read fixed held directory", code);
      break;
    }
    size_t pos = 0;
    while (true) {
      require(pos <= bytes.size() - field, "bounded directory entry header");
      const auto* row = reinterpret_cast<const FILE_FULL_DIR_INFO*>(bytes.data() + pos);
      require(row->FileNameLength > 0 && row->FileNameLength <= 400 &&
              row->FileNameLength % sizeof(wchar_t) == 0 &&
              row->FileNameLength <= bytes.size() - pos - field, "bounded directory entry leaf");
      const std::wstring name(row->FileName, row->FileNameLength / sizeof(wchar_t));
      require(++scanned <= 79, "fixed directory scan cap");
      if (name != L"." && name != L"..") require(expected.erase(name) == 1, "unexpected exact-runtime entry");
      if (!row->NextEntryOffset) break;
      require(row->NextEntryOffset >= field + row->FileNameLength && row->NextEntryOffset % alignof(FILE_FULL_DIR_INFO) == 0 &&
              row->NextEntryOffset <= bytes.size() - pos - field, "bounded next directory entry");
      pos += row->NextEntryOffset;
    }
  }
  require(expected.empty(), "expected runtime entries are missing");
}

static std::vector<Handle> runtime_files(HANDLE root, PSID owner, const FILE_ID_INFO& volume) {
  static_assert(std::size(kFiles) == 74 && std::size(kDirectories) == 3);
  std::vector<Handle> sub; sub.reserve(std::size(kDirectories));
  std::vector<std::set<std::wstring>> names(1 + std::size(kDirectories));
  for (auto directory : kDirectories) {
    names[0].insert(directory);
    sub.push_back(admitted_directory(root, directory, owner, volume));
  }
  const auto slot = [](const std::wstring& d) -> size_t {
    if (d.empty()) return 0;
    for (size_t i = 0; i < std::size(kDirectories); ++i) if (d == kDirectories[i]) return i + 1;
    throw Failure{"unknown compiled fixture directory", 0};
  };
  for (const auto& pinned : kFiles) {
    const auto [folder, name] = split(pinned.name);
    require(names[slot(folder)].insert(name).second, "duplicate compiled fixture leaf");
  }
  exact_names(root, names[0]);
  for (size_t i = 0; i < sub.size(); ++i) exact_names(sub[i].value, names[i + 1]);

  std::vector<Handle> files; files.reserve(std::size(kFiles));
  for (const auto& pinned : kFiles) {
    const auto [folder, name] = split(pinned.name);
    const auto idx = slot(folder);
    auto file = relative(idx ? sub[idx - 1].value : root, name.c_str(), rd_file, FILE_SHARE_READ, nt_open);
    require(same_volume(volume, check_object(file.value, false, true)), "same-volume direct runtime file");
    private_inherited(file.value, owner);
    LARGE_INTEGER size{};
    checked(GetFileSizeEx(file.value, &size), "query held runtime length");
    require(size.QuadPart >= 0 && static_cast<std::uint64_t>(size.QuadPart) == pinned.size, "exact runtime length");
    files.push_back(std::move(file));
  }
  // Keep directory handles too, while still preserving pinned file order at the front.
  for (auto& object : sub) files.push_back(std::move(object));
  return files;
}

struct HashProvider {
  BCRYPT_ALG_HANDLE value{};
  ~HashProvider() { if (value) BCryptCloseAlgorithmProvider(value, 0); }
};
struct HashHandle {
  BCRYPT_HASH_HANDLE value{};
  ~HashHandle() { if (value) BCryptDestroyHash(value); }
};
static void check_bytes(const std::vector<Handle>& files) {
  HashProvider algorithm;
  require(BCryptOpenAlgorithmProvider(&algorithm.value, BCRYPT_SHA256_ALGORITHM, nullptr, 0) >= 0,
          "stock SHA-256 available");
  DWORD bytes = 0, written = 0;
  require(BCryptGetProperty(algorithm.value, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&bytes),
            static_cast<ULONG>(sizeof(bytes)), &written, 0) >= 0 && written == sizeof(bytes) && bytes > 0 && bytes <= 16'384,
          "bounded SHA-256 object");
  std::vector<BYTE> object(bytes), buffer(1 << 20);
  std::uint64_t total = 0;
  for (size_t i = 0; i < std::size(kFiles); ++i) {
    const auto& pin = kFiles[i];
    HashHandle digest;
    require(BCryptCreateHash(algorithm.value, &digest.value, object.data(), bytes, nullptr, 0, 0) >= 0,
            "initialize SHA-256");
    std::uint64_t left = pin.size;
    while (left) {
      const DWORD wanted = static_cast<DWORD>(left < buffer.size() ? left : buffer.size());
      DWORD got = 0;
      checked(ReadFile(files[i].value, buffer.data(), wanted, &got, nullptr), "read held runtime bytes");
      require(got > 0 && got <= wanted, "bounded runtime read");
      require(BCryptHashData(digest.value, buffer.data(), got, 0) >= 0, "hash held runtime bytes");
      total += got;
      left -= got;
    }
    DWORD trailing = 0;
    checked(ReadFile(files[i].value, buffer.data(), 1, &trailing, nullptr), "check held runtime EOF");
    require(trailing == 0 && total <= 314696605, "exact bounded runtime end");
    std::array<BYTE,32> output{};
    require(BCryptFinishHash(digest.value, output.data(), static_cast<ULONG>(output.size()), 0) >= 0, "finish SHA-256");
    constexpr char hex[] = "0123456789abcdef";
    for (size_t j = 0; j < output.size(); ++j)
      require(pin.sha[2*j] == hex[output[j] >> 4] && pin.sha[2*j+1] == hex[output[j] & 15], "runtime bytes did not match");
  }
  require(total == 314696605, "exact full byte inventory");
}

static OwnedLocal* descriptor_output(OwnedLocal& storage, const std::wstring& input) {
  PSECURITY_DESCRIPTOR sd = nullptr;
  checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(input.c_str(), SDDL_REVISION_1, &sd, nullptr),
          "exact fixture security descriptor");
  storage.value = sd;
  return &storage;
}
static bool check_access(PSECURITY_DESCRIPTOR sd, HANDLE token, DWORD access) {
  GENERIC_MAPPING map{FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_GENERIC_EXECUTE, FILE_ALL_ACCESS};
  alignas(PRIVILEGE_SET) std::array<BYTE,4096> space{};
  DWORD bytes = static_cast<DWORD>(space.size()), granted = 0;
  BOOL allowed = FALSE;
  checked(AccessCheck(sd, token, access, &map, reinterpret_cast<PPRIVILEGE_SET>(space.data()),
    &bytes, &granted, &allowed), "evaluate exact known second-user token");
  return allowed && (granted & access) == access;
}
static void second_user(HANDLE child, const std::wstring& owner) {
  const auto name = env(L"CHVM_FIXTURE_GUEST");
  require(name.starts_with(L"ChvmM70") && name.size() == 19, "fixed synthetic account name");
  for (const auto c : std::wstring_view(name).substr(7))
    require((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'), "synthetic account suffix");
  auto password = env(L"CHVM_FIXTURE_GUEST_PASSWORD");
  Handle guest;
  const BOOL authenticated = LogonUserW(name.c_str(), L".", password.c_str(), LOGON32_LOGON_NETWORK,
    LOGON32_PROVIDER_DEFAULT, &guest.value);
  const DWORD status = authenticated ? 0 : GetLastError();
  SecureZeroMemory(password.data(), password.size() * sizeof(wchar_t));
  SetEnvironmentVariableW(L"CHVM_FIXTURE_GUEST_PASSWORD", nullptr);
  require(authenticated, "synthetic second account network token", status);
  const auto sid = token_sid(guest.value);
  require(sid != owner && sid == env(L"CHVM_FIXTURE_GUEST_SID"), "exact distinct second user identity");
  alignas(DWORD) BYTE admin[SECURITY_MAX_SID_SIZE]{};
  DWORD admin_size = static_cast<DWORD>(sizeof(admin));
  checked(CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr, admin, &admin_size), "well-known administrator identity");
  BOOL administrator = FALSE;
  checked(CheckTokenMembership(guest.value, admin, &administrator), "second user administrator membership");
  require(!administrator, "second user is not an administrator");
  OwnedLocal control;
  descriptor_output(control, L"O:" + owner + L"G:" + owner + L"D:P(A;;FA;;;" + sid + L")");
  require(check_access(control.value, guest.value, FILE_READ_DATA | FILE_ADD_FILE),
          "second-user AccessCheck positive control");
  Security actual(child);
  require(!check_access(actual.value, guest.value, FILE_READ_DATA) &&
          !check_access(actual.value, guest.value, FILE_ADD_FILE) &&
          !check_access(actual.value, guest.value, FILE_ADD_SUBDIRECTORY) &&
          !check_access(actual.value, guest.value, WRITE_DAC), "second-user access unexpectedly allowed");
  std::cout << "second-user-access=read-and-mutation-refused\n";
}
static bool missing_child(HANDLE directory, const std::wstring& leaf) {
  try {
    static_cast<void>(relative(directory, leaf.c_str(), FILE_READ_ATTRIBUTES, share_read_write, nt_open));
  } catch (const Failure& f) {
    return std::string_view(f.stage) == "native single-leaf open" && f.code == 0xC0000034U;
  }
  return false;
}
static void profile(HANDLE home, PSID owner_sid, const std::wstring& owner,
                    const FILE_ID_INFO& volume, std::wstring_view mode) {
  auto original = relative(home, L"profiles", rd_dir, share_read_write, nt_open);
  auto profiles = relative(home, L"profiles", rd_dir | FILE_ADD_SUBDIRECTORY,
    share_read_write, nt_open);
  const auto reopened = check_object(profiles.value,true);
  require(same_volume(volume,reopened) && same_identity(reopened,check_object(original.value,true)),
          "reopened exact direct profiles directory");
  private_inherited(profiles.value, owner_sid);
  OwnedLocal descriptor;
  descriptor_output(descriptor, L"O:" + owner + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + owner + L")");
  const auto leaf = new_leaf();
  const auto start = std::chrono::steady_clock::now();
  {
    auto child = relative(profiles.value, leaf.c_str(), FILE_READ_ATTRIBUTES | READ_CONTROL | DELETE,
      0, nt_create, descriptor.value, true, delete_on_close);
    require(same_volume(volume, check_object(child.value, true)), "fresh profile volume");
    check_private(child.value, owner_sid);
    const auto cost = std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count();
    std::cout << "profile-ms=" << cost << "\n";
    if (mode == L"--guest") second_user(child.value, owner);
    if (mode == L"--hold") {
      std::cout << "holding-fresh-profile\n" << std::flush;
      static_cast<void>(std::getchar()); // Test controller releases or aborts this process.
    }
  }
  require(missing_child(profiles.value, leaf), "owned empty profile removed");
  std::cout << "fresh-profile=deleted\n";
}

static void seed_foreign(HANDLE home, PSID owner_sid, const std::wstring& owner, const FILE_ID_INFO& volume) {
  require(missing_child(home,L"profiles"), "foreign control must not replace existing profiles");
  auto guest = env(L"CHVM_FIXTURE_GUEST_SID");
  PSID parsed = nullptr;
  checked(ConvertStringSidToSidW(guest.c_str(), &parsed), "parse exact fixture second-user SID");
  OwnedLocal guest_sid;
  guest_sid.value = parsed;
  require(!trusted(parsed, owner_sid), "foreign control is not trusted owner or privilege");
  auto checked_home = home;
  OwnedLocal descriptor;
  descriptor_output(descriptor, L"O:" + owner + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + owner +
    L")(A;;0x00000006;;;" + guest + L")");
  auto created = relative(checked_home, L"profiles", rd_dir, share_read_write, nt_create, descriptor.value, true);
  require(same_volume(volume, check_object(created.value,true)), "created foreign grant fixture within held home");
  std::cout << "foreign-grant-control=created-exclusively\n";
}

static void verify(std::wstring_view mode, const std::wstring& leaf) {
  require(env(L"GITHUB_ACTIONS") == L"true" && env(L"GITHUB_REPOSITORY") == L"amirkabiri/chvm" &&
    env(L"RUNNER_OS") == L"Windows" && env(L"RUNNER_ARCH") == L"X64" && fixture_name(leaf),
    "disposable owner-run AMD64 fixture only");
  const auto started = std::chrono::steady_clock::now();
  Handle token;
  checked(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "process token");
  const auto literal = token_sid(token.value);
  OwnedLocal owner;
  PSID sid = nullptr;
  checked(ConvertStringSidToSidW(literal.c_str(), &sid), "exact process user SID");
  owner.value = sid;
  auto location = profile_local();
  bool admitted = false;
  auto held = open_path(location,sid,admitted);
  require(admitted, "stock LocalAppData read-only ancestry admission");
  const auto volume = check_object(held.front().value, true);
  auto root = admitted_directory(held.back().value, leaf, sid, volume);
  if (mode == L"--seed-foreign") {
    auto home = relative(root.value,L"browser home",rd_dir | FILE_ADD_SUBDIRECTORY,
                          share_read_write,nt_open);
    require(same_volume(volume, check_object(home.value,true)), "direct sandbox home");
    private_inherited(home.value,sid);
    seed_foreign(home.value,sid,literal,volume);
    return;
  }
  auto home = admitted_directory(root.value,L"browser home",sid,volume);
  auto installs = admitted_directory(home.value,L"installs",sid,volume);
  auto app = admitted_directory(installs.value,L"70.0.3538.0",sid,volume);
  auto files = runtime_files(app.value,sid,volume);
  auto elapsed = std::chrono::steady_clock::now();
  std::cout << "path-ms=" << std::chrono::duration<double,std::milli>(elapsed-started).count() << "\n";
  check_bytes(files);
  std::cout << "hash-ms=" << std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-elapsed).count() << "\n";
  profile(home.value,sid,literal,volume,mode);
  std::cout << "verified-runtime=74-files-3-directories-314696605-bytes\n";
}

int wmain(int argc, const wchar_t* argv[]) {
  try {
    require(argc == 3, "fixed fixture invocation");
    const std::wstring_view mode = argv[1];
    require(mode == L"--check" || mode == L"--hold" || mode == L"--guest" || mode == L"--seed-foreign",
            "fixed fixture mode");
    verify(mode, argv[2]);
    return 0;
  } catch (const Failure& f) {
    std::cerr << "Native M70 qualification refused: " << f.stage << " (" << f.code << ")\n";
    return 1;
  }
}
