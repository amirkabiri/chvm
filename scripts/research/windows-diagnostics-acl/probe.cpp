// Research only: stock final handle and two empty runner-owned fixtures.
#define _WIN32_WINNT 0x0A00
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <shlobj.h>
#include <objbase.h>
#include <iostream>
#include <string>
#include <vector>

struct Result { bool ntfs_acl_directory; bool exact; };

static Result inspect(const wchar_t* name, PSID user, PSID system) {
  const HANDLE h = CreateFileW(name, READ_CONTROL | FILE_READ_ATTRIBUTES,
    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
    OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (h == INVALID_HANDLE_VALUE) return {};
  FILE_ATTRIBUTE_TAG_INFO tag{};
  wchar_t fs[16]{};
  DWORD flags = 0;
  bool volume = GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tag, static_cast<DWORD>(sizeof(tag))) &&
    (tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
    !(tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
    GetVolumeInformationByHandleW(h, nullptr, 0, nullptr, nullptr, &flags, fs, 16) &&
    (flags & FILE_PERSISTENT_ACLS) && std::wstring(fs) == L"NTFS";
  PACL dacl = nullptr;
  PSID owner = nullptr;
  PSECURITY_DESCRIPTOR sd = nullptr;
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  bool ok = volume && GetSecurityInfo(h, SE_FILE_OBJECT,
    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
    &owner, nullptr, &dacl, nullptr, &sd) == ERROR_SUCCESS &&
    sd && owner && EqualSid(owner, user) &&
    GetSecurityDescriptorControl(sd, &control, &revision) &&
    (control & SE_DACL_PROTECTED) && dacl && IsValidAcl(dacl) && dacl->AceCount == 2;
  bool seenUser = false, seenSystem = false;
  if (ok) for (DWORD i = 0; i < 2; ++i) {
    void* item = nullptr;
    if (!GetAce(dacl, i, &item) || !item) { ok = false; break; }
    auto* header = static_cast<ACE_HEADER*>(item);
    if (header->AceType != ACCESS_ALLOWED_ACE_TYPE || header->AceFlags != 0 ||
        header->AceSize < sizeof(ACCESS_ALLOWED_ACE)) { ok = false; break; }
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(item);
    auto* sid = &ace->SidStart;
    if (!IsValidSid(sid) || ace->Mask != FILE_ALL_ACCESS) { ok = false; break; }
    if (EqualSid(sid, user) && !seenUser) seenUser = true;
    else if (EqualSid(sid, system) && !seenSystem) seenSystem = true;
    else { ok = false; break; }
  }
  if (sd) LocalFree(sd);
  CloseHandle(h);
  return {volume, ok && seenUser && seenSystem};
}

static bool create(const std::wstring& name, const std::wstring& sddl) {
  PSECURITY_DESCRIPTOR sd = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
      sddl.c_str(), SDDL_REVISION_1, &sd, nullptr)) return false;
  SECURITY_ATTRIBUTES attr{static_cast<DWORD>(sizeof(SECURITY_ATTRIBUTES)), sd, FALSE};
  const bool created = CreateDirectoryW(name.c_str(), &attr) != FALSE;
  LocalFree(sd);
  return created;
}

int wmain(int argc, wchar_t** argv) {
  if (argc != 2) return 2;
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 3;
  DWORD bytes = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &bytes);
  if (!bytes || bytes > 16384) { CloseHandle(token); return 3; }
  std::vector<BYTE> buffer(bytes);
  const bool got = GetTokenInformation(token, TokenUser, buffer.data(), bytes, &bytes) != FALSE;
  CloseHandle(token);
  if (!got) return 3;
  PSID user = reinterpret_cast<const TOKEN_USER*>(buffer.data())->User.Sid;
  alignas(DWORD) BYTE system[SECURITY_MAX_SID_SIZE]{};
  DWORD systemSize = static_cast<DWORD>(sizeof(system));
  if (!IsValidSid(user) || !CreateWellKnownSid(WinLocalSystemSid, nullptr, system, &systemSize)) return 3;
  wchar_t* sid = nullptr;
  if (!ConvertSidToStringSidW(user, &sid)) return 3;
  const std::wstring owner(sid);
  LocalFree(sid);
  const std::wstring privateDir = std::wstring(argv[1]) + L"\\private";
  const std::wstring extraAce = std::wstring(argv[1]) + L"\\extra-ace";
  const std::wstring acl = L"O:" + owner + L"D:P(A;;FA;;;SY)(A;;FA;;;" + owner + L")";
  if (!create(privateDir, acl) || !create(extraAce, acl + L"(A;;FR;;;BU)")) return 4;
  const auto good = inspect(privateDir.c_str(), user, system);
  const auto reject = inspect(extraAce.c_str(), user, system);
  if (!good.ntfs_acl_directory || !good.exact || !reject.ntfs_acl_directory || reject.exact) return 5;
  std::cout << "Exact private DACL accepted; extra fixture ACE rejected on opened NTFS directories.\n";
  PWSTR stock = nullptr;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &stock))) {
    const auto result = inspect(stock, user, system);
    std::cout << "Stock LocalAppData final handle: NTFS ACL directory=" << result.ntfs_acl_directory
      << " exact private DACL=" << result.exact << "\n";
    CoTaskMemFree(stock);
  } else std::cout << "Stock known folder unavailable.\n";
}
