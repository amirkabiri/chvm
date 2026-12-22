// Inert, self-built test image. No argv, browser, networking, or external data.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
int wmain() {
#ifdef CHVM_MATCHED
  constexpr auto name=L"admitted.marker";
  constexpr int status=41;
#else
  constexpr auto name=L"alternate.marker";
  constexpr int status=42;
#endif
  const HANDLE made=CreateFileW(name,GENERIC_WRITE,0,nullptr,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
  if(made==INVALID_HANDLE_VALUE) return 70;
  constexpr char marker[]="inert-self-built-fixture";
  DWORD written=0;
  const bool ok=WriteFile(made,marker,static_cast<DWORD>(sizeof(marker)-1),&written,nullptr) &&
    written==sizeof(marker)-1 && FlushFileBuffers(made);
  CloseHandle(made);
  return ok ? status : 71;
}
