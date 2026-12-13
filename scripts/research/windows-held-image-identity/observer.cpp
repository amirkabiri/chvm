// Disposable Win32 image identity experiment. Only self-built inert fixtures may run.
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
#include <algorithm>
#include <cstdint>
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
  if (depth == 0) std::cout << "Exact Windows Modules Installer root identity matched.\n";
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
  if (accepted) std::cout << "Read-only depth " << depth << ": admitted ACL shape.\n";
  return owner_in_policy && accepted;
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


static constexpr DWORD share_directory = FILE_SHARE_READ | FILE_SHARE_WRITE;
static constexpr DWORD read_dir = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | READ_CONTROL;
static bool same_id(const FILE_ID_INFO& a, const FILE_ID_INFO& b) {
  return same_volume(a,b) && std::memcmp(&a.FileId,&b.FileId,sizeof(a.FileId)) == 0;
}
static std::wstring env(const wchar_t* name) {
  wchar_t buffer[260]{};
  const auto count = GetEnvironmentVariableW(name,buffer,260);
  require(count > 0 && count < 260, "finite disposable-runner environment");
  return std::wstring(buffer,count);
}
static bool fixture_name(const std::wstring_view leaf) {
  constexpr std::wstring_view prefix=L"chvm-image-fixture-";
  if (!leaf.starts_with(prefix) || leaf.size() != prefix.size()+32) return false;
  return std::all_of(leaf.begin()+prefix.size(),leaf.end(),[](wchar_t c) {
    return (c>=L'0' && c<=L'9') || (c>=L'a' && c<=L'f');
  });
}
static std::wstring canonical_path(HANDLE handle) {
  wchar_t buffer[1024]{};
  const DWORD got = GetFinalPathNameByHandleW(handle,buffer,1024,FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  require(got > 4 && got < 1024 && std::wstring_view(buffer,4) == L"\\\\?\\", "bounded canonical handle path");
  return std::wstring(buffer+4, got-4);
}
static bool same_name(std::wstring_view lhs, std::wstring_view rhs) {
  return CompareStringOrdinal(lhs.data(),static_cast<int>(lhs.size()),
    rhs.data(),static_cast<int>(rhs.size()),TRUE) == CSTR_EQUAL;
}
static Handle opened(const std::wstring& path, bool directory) {
  const auto access = directory ? read_dir : GENERIC_READ | FILE_READ_ATTRIBUTES | READ_CONTROL;
  Handle h(CreateFileW(path.c_str(),access,directory ? share_directory : FILE_SHARE_READ,
    nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT | (directory ? FILE_FLAG_BACKUP_SEMANTICS : 0),nullptr));
  require(h.value != INVALID_HANDLE_VALUE, directory ? "open fixed directory" : "open fixed verified image",GetLastError());
  static_cast<void>(check_object(h.value,directory,!directory));
  require(same_name(path,canonical_path(h.value)), "no redirected handle path");
  return h;
}
static std::vector<Handle> ancestry(const std::wstring& path,PSID owner) {
  const auto drive=path.substr(0,3);
  require(drive == L"C:\\" && GetDriveTypeW(drive.c_str())==DRIVE_FIXED, "expected stock local volume");
  std::vector<Handle> held;
  held.push_back(opened(drive,true));
  DWORD flags=0;
  wchar_t fs[16]{};
  checked(GetVolumeInformationByHandleW(held.back().value,nullptr,0,nullptr,nullptr,&flags,fs,16),
    "held stock file system");
  require((flags & FILE_PERSISTENT_ACLS) && std::wstring_view(fs)==L"NTFS","stock NTFS ACL volume");
  require(adequate(held.back().value,owner,false,0),"stock drive root owner/ACL");
  const auto id=check_object(held.front().value,true);
  size_t at=3;
  while(at<path.size()) {
    const auto stop=path.find(L'\\',at);
    const auto final=stop==std::wstring::npos;
    require(held.size()<20 && (final || stop>at),"bounded stock path depth");
    auto handle=opened(path.substr(0,final ? path.size() : stop),true);
    require(same_volume(id,check_object(handle.value,true)),"one stock NTFS volume");
    require(adequate(handle.value,owner,final,held.size()),"held ancestor owner and ACL");
    held.push_back(std::move(handle));
    if(final) break;
    at=stop+1;
  }
  return held;
}
struct Algorithm {
  BCRYPT_ALG_HANDLE value{};
  ~Algorithm(){ if(value) BCryptCloseAlgorithmProvider(value,0); }
};
struct Digest {
  BCRYPT_HASH_HANDLE value{};
  ~Digest(){ if(value) BCryptDestroyHash(value); }
};
static std::wstring hash(HANDLE image) {
  LARGE_INTEGER length{}, zero{};
  checked(GetFileSizeEx(image,&length),"fixed-size inert image");
  require(length.QuadPart>0 && length.QuadPart<=2'097'152,"bounded inert image length");
  checked(SetFilePointerEx(image,zero,nullptr,FILE_BEGIN),"read image handle from beginning");
  Algorithm a;
  require(BCryptOpenAlgorithmProvider(&a.value,BCRYPT_SHA256_ALGORITHM,nullptr,0)>=0,"stock CNG SHA256");
  DWORD size=0,got=0;
  require(BCryptGetProperty(a.value,BCRYPT_OBJECT_LENGTH,reinterpret_cast<PUCHAR>(&size),
    static_cast<ULONG>(sizeof(size)),&got,0)>=0 && got==sizeof(size) && size>0 && size<=16'384,
    "bounded SHA256 state");
  std::vector<BYTE> object(size);
  Digest d;
  require(BCryptCreateHash(a.value,&d.value,object.data(),size,nullptr,0,0)>=0,"create inert image digest");
  std::array<BYTE,8192> block{};
  auto left=length.QuadPart;
  while(left>0) {
    const DWORD want=static_cast<DWORD>(std::min<long long>(left,static_cast<long long>(block.size())));
    DWORD n=0;
    checked(ReadFile(image,block.data(),want,&n,nullptr),"read from the verified image handle");
    require(n>0 && n<=want && BCryptHashData(d.value,block.data(),n,0)>=0,"bounded image digest input");
    left-=n;
  }
  DWORD extra=0;
  checked(ReadFile(image,block.data(),1,&extra,nullptr),"verify image EOF");
  require(extra==0,"verified image length remained exact");
  std::array<BYTE,32> digest{};
  require(BCryptFinishHash(d.value,digest.data(),static_cast<ULONG>(digest.size()),0)>=0,"finish image hash");
  constexpr wchar_t digits[]=L"0123456789abcdef";
  std::wstring result;
  for(const auto b:digest){ result+=digits[b>>4]; result+=digits[b&15]; }
  return result;
}
static bool known_sha(std::wstring_view value) {
  return value.size()==64 && std::all_of(value.begin(),value.end(),[](wchar_t x) {
    return (x>=L'0'&&x<=L'9')||(x>=L'a'&&x<=L'f');
  });
}
static bool absent(const std::wstring& path) {
  return GetFileAttributesW(path.c_str())==INVALID_FILE_ATTRIBUTES &&
    (GetLastError()==ERROR_FILE_NOT_FOUND || GetLastError()==ERROR_PATH_NOT_FOUND);
}
static bool normal_sharing_refusal(DWORD code) {
  return code==ERROR_SHARING_VIOLATION || code==ERROR_ACCESS_DENIED || code==ERROR_LOCK_VIOLATION;
}
static void rename_control(const std::wstring& path,const std::wstring& moved) {
  checked(MoveFileExW(path.c_str(),moved.c_str(),0),"pre-hold rename positive control");
  checked(MoveFileExW(moved.c_str(),path.c_str(),0),"restore pre-hold rename control");
}
static void locked_name(const std::wstring& path,const std::wstring& moved) {
  if(MoveFileExW(path.c_str(),moved.c_str(),0)) {
    MoveFileExW(moved.c_str(),path.c_str(),0);
    throw Failure{"held path was unexpectedly replaceable",0};
  }
  require(normal_sharing_refusal(GetLastError()) && absent(moved),"held path denied rename");
}

static void close_debug_file(const DEBUG_EVENT& ev) {
  HANDLE image=nullptr;
  if(ev.dwDebugEventCode==CREATE_PROCESS_DEBUG_EVENT) image=ev.u.CreateProcessInfo.hFile;
  if(ev.dwDebugEventCode==LOAD_DLL_DEBUG_EVENT) image=ev.u.LoadDll.hFile;
  if(image && image!=INVALID_HANDLE_VALUE) CloseHandle(image);
}
struct Child {
  Handle job,process,thread;
  DWORD pid=0,tid=0;
  DEBUG_EVENT event{};
  bool waiting=false,debugged=false,joined=false;
  void continue_pending() {
    if(!waiting) return;
    checked(ContinueDebugEvent(event.dwProcessId,event.dwThreadId,DBG_CONTINUE),"continue known debug event");
    waiting=false;
  }
  void spawn(const std::wstring& image,const std::wstring& root) {
    job.value=CreateJobObjectW(nullptr,nullptr);
    require(job.value && job.value!=INVALID_HANDLE_VALUE,"owned join-on-close job");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    checked(SetInformationJobObject(job.value,JobObjectExtendedLimitInformation,&limits,
      static_cast<DWORD>(sizeof(limits))),"kill owned job on controller close");
    STARTUPINFOW si{};
    si.cb=static_cast<DWORD>(sizeof(si));
    PROCESS_INFORMATION pi{};
    wchar_t child_env[]=L"SystemRoot=C:\\Windows\0WINDIR=C:\\Windows\0";
    checked(CreateProcessW(image.c_str(),nullptr,nullptr,nullptr,FALSE,
      DEBUG_ONLY_THIS_PROCESS|CREATE_NO_WINDOW|CREATE_UNICODE_ENVIRONMENT,
      child_env,root.c_str(),&si,&pi), "create inert process under the documented debug stop");
    process.value=pi.hProcess; thread.value=pi.hThread; pid=pi.dwProcessId; tid=pi.dwThreadId;
    debugged=true;
    checked(DebugSetProcessKillOnExit(TRUE),"fail closed if observer exits");
    checked(AssignProcessToJobObject(job.value,process.value),"own the suspended process job without breakaway");
  }
  Handle image_event() {
    checked(WaitForDebugEvent(&event,1800),"bounded pre-user-mode create debug event");
    waiting=true;
    require(event.dwProcessId==pid && event.dwThreadId==tid && event.dwDebugEventCode==CREATE_PROCESS_DEBUG_EVENT,
      "exact owned initial create event");
    // CREATE_PROCESS_DEBUG_EVENT has frozen this owned process before user-mode
    // execution. We add a separate suspend count before allowing any
    // ContinueDebugEvent so debugger detach cannot implicitly admit execution.
    require(SuspendThread(thread.value)==0,"exact explicit suspension added inside create event");
    Handle file(event.u.CreateProcessInfo.hFile);
    event.u.CreateProcessInfo.hFile=nullptr;
    require(file.value && file.value!=INVALID_HANDLE_VALUE,"kernel-reported image file handle is available");
    require(GetProcessId(event.u.CreateProcessInfo.hProcess)==pid,"event process is the owned process");
    return file;
  }
  void reject_and_join() {
    checked(TerminateProcess(process.value,91),"terminate mismatched suspended fixture");
    continue_pending();
    const auto deadline=GetTickCount64()+1700;
    bool exit_event=false;
    while(!exit_event && GetTickCount64()<deadline) {
      DEBUG_EVENT next{};
      if(!WaitForDebugEvent(&next,50)) continue;
      close_debug_file(next);
      require(next.dwProcessId==pid,"cleanup event belongs to owned process");
      exit_event=next.dwDebugEventCode==EXIT_PROCESS_DEBUG_EVENT;
      checked(ContinueDebugEvent(next.dwProcessId,next.dwThreadId,DBG_CONTINUE),"drain owned debug shutdown event");
    }
    require(exit_event && WaitForSingleObject(process.value,300)==WAIT_OBJECT_0,"join mismatched process and drain its exit event");
    DWORD status=0;
    checked(GetExitCodeProcess(process.value,&status),"mismatch termination status");
    require(status==91,"mismatch exited by explicit termination, not fixture code");
    debugged=false;
    joined=true;
  }
  void detach_still_suspended() {
    continue_pending();
    checked(DebugActiveProcessStop(pid),"detach debugger from matched, still-suspended fixture");
    debugged=false;
    BOOL present=TRUE;
    checked(CheckRemoteDebuggerPresent(process.value,&present),"observe debugger detach");
    require(!present,"no debugger at fixture resume");
  }
  void resume_and_join() {
    require(ResumeThread(thread.value)==1,"one owned explicit suspend count remained after detach");
    require(WaitForSingleObject(process.value,1800)==WAIT_OBJECT_0,"join admitted inert fixture");
    DWORD status=0;
    checked(GetExitCodeProcess(process.value,&status),"matched inert fixture status");
    require(status==41,"only the expected inert test payload ran");
    joined=true;
  }
  ~Child() {
    if(joined || !process.value || process.value==INVALID_HANDLE_VALUE) return;
    TerminateProcess(process.value,91);
    if(waiting) {
      close_debug_file(event);
      ContinueDebugEvent(event.dwProcessId,event.dwThreadId,DBG_CONTINUE);
    }
    if(debugged && pid) DebugActiveProcessStop(pid);
    WaitForSingleObject(process.value,600);
  }
};

static bool compare_case(const std::wstring& candidate,const std::wstring& candidate_sha,
                         const std::wstring& root,const std::wstring& stamp,
                         const std::wstring& unexpected_stamp,const FILE_ID_INFO& expected, bool admit) {
  Child child;
  child.spawn(candidate,root);
  const auto image=child.image_event();
  // Compare the kernel's event file handle, not a reopened image-name string.
  const auto image_id=check_object(image.value,false,true);
  require(hash(image.value)==candidate_sha,"event image handle has exact self-built fixture bytes");
  require(absent(stamp)&&absent(unexpected_stamp),"no inert payload ran before admission");
  const auto matched=same_id(expected,image_id);
  require(matched==admit,"exact volume and file ID admission decision");
  if(!matched) {
    child.reject_and_join();
    require(absent(stamp)&&absent(unexpected_stamp),"mismatch never reached fixture code");
    return false;
  }
  locked_name(candidate,root+L"\\park.exe");
  locked_name(root+L"\\images",root+L"\\moved images");
  Handle writer(CreateFileW(candidate.c_str(),GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
    nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
  require(writer.value==INVALID_HANDLE_VALUE && normal_sharing_refusal(GetLastError()),"held image refused an ordinary writer");
  const auto reread=opened(candidate,false);
  require(same_id(image_id,check_object(reread.value,false,true)),"current direct name still resolves to admitted event ID");
  child.detach_still_suspended();
  require(absent(stamp)&&absent(unexpected_stamp),"explicit suspension held after detach");
  child.resume_and_join();
  require(!absent(stamp)&&absent(unexpected_stamp),"matched fixture alone produced its marker");
  return true;
}

static void run(const std::wstring& leaf,const std::wstring& good_sha,const std::wstring& other_sha) {
  require(env(L"GITHUB_ACTIONS")==L"true" && env(L"GITHUB_REPOSITORY")==L"amirkabiri/chvm" &&
    env(L"RUNNER_ARCH")==L"X64" && env(L"RUNNER_OS")==L"Windows" &&
    fixture_name(leaf)&&known_sha(good_sha)&&known_sha(other_sha)&&good_sha!=other_sha,
    "disposable stock x64 fixture inputs only");
  Handle token;
  checked(OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token.value),"observer process owner token");
  const auto literal=token_sid(token.value);
  OwnedLocal ownership;
  PSID sid=nullptr;
  checked(ConvertStringSidToSidW(literal.c_str(),&sid),"exact observer user SID");
  ownership.value=sid;
  const auto root=profile_local()+L"\\"+leaf;
  const auto dir=root+L"\\images";
  const auto good=dir+L"\\admitted.exe";
  const auto other=dir+L"\\alternate.exe";
  const auto copy=dir+L"\\same bytes different file.exe";
  const auto stamp=root+L"\\admitted.marker";
  const auto unexpected=root+L"\\alternate.marker";
  auto held=ancestry(root,sid);
  // Prove this user could rename before the specific held handles are obtained.
  rename_control(dir,root+L"\\moved images");
  rename_control(good,root+L"\\park.exe");
  {
    Handle writable(CreateFileW(good.c_str(),GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
      nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    require(writable.value!=INVALID_HANDLE_VALUE,"pre-hold ordinary write positive control");
  }
  held.push_back(opened(dir,true));
  const auto anchor=check_object(held.front().value,true);
  require(same_volume(anchor,check_object(held.back().value,true)) &&
    adequate(held.back().value,sid,true,held.size()-1),"direct runtime folder in one admitted volume");
  bool refused_junction=false;
  try { static_cast<void>(opened(root+L"\\fixture junction",true)); }
  catch(const Failure& f) { refused_junction=std::string_view(f.stage)=="reject reparse object"; }
  require(refused_junction,"reject fixture directory junction before process creation");
  const auto alias=root+L"\\fixture hardlink.exe";
  checked(CreateHardLinkW(alias.c_str(),good.c_str(),nullptr),"create owned hardlink negative");
  bool refused_link=false;
  try { static_cast<void>(opened(good,false)); }
  catch(const Failure& f) { refused_link=std::string_view(f.stage)=="reject multiply-linked record"; }
  checked(DeleteFileW(alias.c_str()),"remove owned alias only");
  require(refused_link,"reject multiply-linked verified image");
  std::cout << "reparse directory and hardlinked image both refused before process creation.\n";
  auto expected=opened(good,false);
  auto wrong=opened(other,false);
  auto duplicate=opened(copy,false);
  const auto expected_id=check_object(expected.value,false,true);
  require(same_volume(anchor,expected_id) &&
    same_volume(anchor,check_object(wrong.value,false,true)) &&
    same_volume(anchor,check_object(duplicate.value,false,true)),"all self-built images in one stock volume");
  require(adequate(expected.value,sid,true,held.size()) && adequate(wrong.value,sid,true,held.size()) &&
    adequate(duplicate.value,sid,true,held.size()),"read-only owner/ACL checks for all inert fixtures");
  require(hash(expected.value)==good_sha && hash(wrong.value)==other_sha && hash(duplicate.value)==good_sha,
    "verify bytes of every held inert candidate before mapping");
  require(!compare_case(other,other_sha,root,stamp,unexpected,expected_id,false),"different image rejected before ResumeThread");
  std::cout << "different-image mismatch: suspended, terminated and joined before marker creation.\n";
  require(!compare_case(copy,good_sha,root,stamp,unexpected,expected_id,false),"duplicate bytes different identity rejected");
  std::cout << "byte-identical duplicate mismatch: verified hash was not enough; suspended process terminated and joined.\n";
  require(compare_case(good,good_sha,root,stamp,unexpected,expected_id,true),"matched inert fixture");
  std::cout << "matched debug-event image file ID while locked; wrote marker only after verified detach and explicit resume; joined.\n";
}
int wmain(int argc,const wchar_t* argv[]) {
  try { require(argc==4,"fixed fixture leaf and two built SHA values"); run(argv[1],argv[2],argv[3]); return 0; }
  catch(const Failure& f){std::cerr<<"Image binding fixture refused: "<<f.stage<<" ("<<f.code<<")\n";return 1;}
}
