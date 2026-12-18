// Stock Windows Authenticode refusal witness only. Nothing executes the PE.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include <wintrust.h>
#include <softpub.h>
#include <array>
#include <cstring>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace {
constexpr wchar_t self_name[] = L"m70-fixed-unsigned-wintrust.exe";
constexpr wchar_t member_name[] = L"chvm-storage-win32-x64.exe";

struct Refused { const char* stage; DWORD status; };
static void need(bool condition, const char* stage, DWORD status = 0) {
  if (!condition) throw Refused{stage, status};
}
static void win(BOOL result, const char* stage) {
  if (!result) throw Refused{stage, GetLastError()};
}
struct Held {
  HANDLE value;
  explicit Held(HANDLE h) : value(h) {
    need(value && value != INVALID_HANDLE_VALUE, "open held fixture object", GetLastError());
  }
  ~Held() { CloseHandle(value); }
  Held(const Held&) = delete;
  Held& operator=(const Held&) = delete;
};

static bool same(const FILE_ID_INFO& left, const FILE_ID_INFO& right) {
  return left.VolumeSerialNumber == right.VolumeSerialNumber &&
    std::memcmp(left.FileId.Identifier, right.FileId.Identifier, sizeof(left.FileId.Identifier)) == 0;
}
static FILE_ID_INFO identity(HANDLE h, bool directory) {
  FILE_ATTRIBUTE_TAG_INFO shape{};
  win(GetFileInformationByHandleEx(h, FileAttributeTagInfo, &shape, static_cast<DWORD>(sizeof(shape))),
      "read held fixture object shape");
  need(GetFileType(h) == FILE_TYPE_DISK && !(shape.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
       ((shape.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory,
       "only direct held NTFS file or directory");
  if (!directory) {
    BY_HANDLE_FILE_INFORMATION meta{};
    win(GetFileInformationByHandle(h, &meta), "read held fixture link count");
    need(meta.nNumberOfLinks == 1 && meta.nFileSizeHigh == 0 &&
         meta.nFileSizeLow >= 256 && meta.nFileSizeLow <= 4 * 1024 * 1024,
         "fixed held PE is single-linked and bounded");
  }
  FILE_ID_INFO id{};
  win(GetFileInformationByHandleEx(h, FileIdInfo, &id, static_cast<DWORD>(sizeof(id))),
      "read held fixture file identity");
  return id;
}
static HANDLE read_dir(const std::wstring& path) {
  return CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES | READ_CONTROL, FILE_SHARE_READ | FILE_SHARE_WRITE,
      nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
}
static HANDLE read_member(const std::wstring& path) {
  return CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
      FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
}
static bool direct_component(std::wstring_view value) {
  return !value.empty() && value != L"." && value != L".." &&
    value.back() != L'.' && value.back() != L' ' && value.find_first_of(L"/\\:*?\"<>|\r\n") == value.npos;
}
static void assert_normal_path(HANDLE held, const std::wstring& path) {
  std::array<wchar_t, MAX_PATH + 8> resolved{};
  const DWORD chars = GetFinalPathNameByHandleW(held, resolved.data(), static_cast<DWORD>(resolved.size()),
                                                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  const std::wstring expected = L"\\\\?\\" + path;
  need(chars > 0 && chars < resolved.size() &&
       CompareStringOrdinal(resolved.data(), static_cast<int>(chars),
                    expected.data(), static_cast<int>(expected.size()), TRUE) == CSTR_EQUAL,
       "same normalized full DOS path as exact held fixture object", GetLastError());
}

static void check_fixture() {
  std::array<wchar_t, MAX_PATH> module{};
  const DWORD chars = GetModuleFileNameW(nullptr, module.data(), static_cast<DWORD>(module.size()));
  need(chars > 3 && chars < module.size(), "bounded fixed verifier path");
  const std::wstring this_path(module.data(), chars);
  const auto cut = this_path.rfind(L'\\');
  need(cut != this_path.npos && this_path.substr(cut + 1) == self_name, "only fixed verifier leaf");
  const auto parent = this_path.substr(0, cut);
  need(parent.ends_with(L"\\private-link") && parent.size() > 3 &&
       ((parent[0] >= L'A' && parent[0] <= L'Z') || (parent[0] >= L'a' && parent[0] <= L'z')) &&
       parent[1] == L':' && parent[2] == L'\\', "direct drive path in private link slot");
  const auto drive = parent.substr(0, 3);
  need(GetDriveTypeW(drive.c_str()) == DRIVE_FIXED, "fixture is on a local fixed drive");
  std::vector<std::unique_ptr<Held>> ancestors;
  ancestors.push_back(std::make_unique<Held>(read_dir(drive)));
  const auto volume = identity(ancestors.back()->value, true).VolumeSerialNumber;
  std::array<wchar_t, 16> fs{};
  DWORD flags = 0;
  win(GetVolumeInformationByHandleW(ancestors.back()->value, nullptr, 0, nullptr, nullptr, &flags,
                                   fs.data(), static_cast<DWORD>(fs.size())), "read fixed local volume");
  need(std::wstring_view(fs.data()) == L"NTFS" && (flags & FILE_PERSISTENT_ACLS),
       "local NTFS with persistent ACLs");
  for (std::size_t begin = 3; begin < parent.size();) {
    const auto slash = parent.find(L'\\', begin);
    const auto end = slash == parent.npos ? parent.size() : slash;
    need(ancestors.size() < 16 && direct_component(std::wstring_view(parent).substr(begin, end - begin)),
         "bounded fixed path ancestry without aliases");
    ancestors.push_back(std::make_unique<Held>(read_dir(parent.substr(0, end))));
    need(identity(ancestors.back()->value, true).VolumeSerialNumber == volume, "held same-volume ancestry");
    begin = end + 1;
  }
  assert_normal_path(ancestors.back()->value, parent);
  const auto full = parent + L"\\" + member_name;
  const Held member(read_member(full));
  const auto expected = identity(member.value, false);
  need(expected.VolumeSerialNumber == volume, "member stays on exact held volume");
  assert_normal_path(member.value, full);
  {
    const Held other(read_member(this_path));
    need(!same(expected, identity(other.value, false)), "different fixed sibling is not the candidate");
  }
  auto bind_path = [&] {
    const Held rebound(read_member(full));
    need(same(expected, identity(rebound.value, false)) && same(expected, identity(member.value, false)),
         "full required trust pathname resolves to the same held PE");
    assert_normal_path(rebound.value, full);
  };
  bind_path();

  WINTRUST_FILE_INFO file{};
  file.cbStruct = static_cast<DWORD>(sizeof(file));
  // WinVerifyTrust requires a non-null full path; the optional read handle
  // is supplied as well. This is path + handle, not a file-only claim.
  file.pcwszFilePath = full.c_str();
  file.hFile = member.value;
  WINTRUST_DATA data{};
  data.cbStruct = static_cast<DWORD>(sizeof(data));
  data.dwUIChoice = WTD_UI_NONE;
  data.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
  data.dwUnionChoice = WTD_CHOICE_FILE;
  data.pFile = &file;
  data.dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_CHAIN;
  data.dwStateAction = WTD_STATEACTION_VERIFY;
  GUID action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
  const auto no_window = reinterpret_cast<HWND>(INVALID_HANDLE_VALUE);
  const LONG verified = WinVerifyTrust(no_window, &action, &data);
  data.dwStateAction = WTD_STATEACTION_CLOSE;  // paired on every result, while all holds stay live
  const LONG closed = WinVerifyTrust(no_window, &action, &data);

  need(closed == ERROR_SUCCESS, "close stock Authenticode provider state", static_cast<DWORD>(closed));
  bind_path();
  // This exact forensic witness only recognizes absence of an embedded
  // signature. Any other status, including zero or incomplete chain/cache
  // evidence, fails the fixture. No launch/acceptance route or catalog try.
  need(verified == TRUST_E_NOSIGNATURE, "expected unsigned stock Authenticode refusal",
       static_cast<DWORD>(verified));
  std::cout << "M70_NATIVE_UNSIGNED_TRUST_REFUSAL: status=0x" << std::hex
            << static_cast<DWORD>(verified)
            << " state-closed bound-held-path cache-only no-dispatch\n";
}
}  // namespace

int wmain(int argc, wchar_t**) {
  if (argc != 1) return 64;
  try {
    check_fixture();
    return 0;
  } catch (const Refused& issue) {
    std::cerr << "M70_NATIVE_TRUST_FIXTURE_FAILED: " << issue.stage << " status=0x"
              << std::hex << issue.status << '\n';
    return 65;
  } catch (...) {
    return 66;
  }
}
