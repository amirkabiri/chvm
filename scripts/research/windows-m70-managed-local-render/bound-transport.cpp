
// Test-fixture controller only. No shell, injection, or external-process attach.
static void close_event_file(DEBUG_EVENT& ev) {
  HANDLE file=nullptr;
  if(ev.dwDebugEventCode==CREATE_PROCESS_DEBUG_EVENT) file=ev.u.CreateProcessInfo.hFile;
  if(ev.dwDebugEventCode==LOAD_DLL_DEBUG_EVENT) file=ev.u.LoadDll.hFile;
  if(file && file!=INVALID_HANDLE_VALUE) CloseHandle(file);
  if(ev.dwDebugEventCode==CREATE_PROCESS_DEBUG_EVENT)ev.u.CreateProcessInfo.hFile=nullptr;
}
struct Attributes {
  std::vector<BYTE> bytes;
  LPPROC_THREAD_ATTRIBUTE_LIST list{};
  ~Attributes(){ if(list) DeleteProcThreadAttributeList(list); }
};
struct VerifiedChild {
  Handle job,process,thread;
  DEBUG_EVENT event{};
  DWORD pid=0,tid=0;
  bool debugged=false,pending=false,joined=false;
  void ack() {
    checked(ContinueDebugEvent(event.dwProcessId,event.dwThreadId,DBG_CONTINUE),"acknowledge only owned debug event");
    pending=false;
  }
  void spawn(const std::wstring& image,std::wstring argv,const std::wstring& cwd,std::wstring envblock,bool pipes) {
    job.value=CreateJobObjectW(nullptr,nullptr);
    require(job.value && job.value!=INVALID_HANDLE_VALUE,"owned kill-on-close job");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    checked(SetInformationJobObject(job.value,JobObjectExtendedLimitInformation,&limits,
      static_cast<DWORD>(sizeof(limits))),"keep child in owned kill-on-close job");
    STARTUPINFOEXW launch{};
    launch.StartupInfo.cb=static_cast<DWORD>(pipes ? sizeof(launch) : sizeof(STARTUPINFOW));
    DWORD flags=DEBUG_ONLY_THIS_PROCESS|CREATE_UNICODE_ENVIRONMENT;
    Handle in,out,err;
    Attributes attr;
    std::array<HANDLE,3> allowed{};
    if(pipes) {
      const HANDLE self=GetCurrentProcess();
      const auto srcin=GetStdHandle(STD_INPUT_HANDLE),srcout=GetStdHandle(STD_OUTPUT_HANDLE);
      require(GetFileType(srcin)==FILE_TYPE_PIPE && GetFileType(srcout)==FILE_TYPE_PIPE,"guardian receives exactly two known pipes");
      checked(DuplicateHandle(self,srcin,self,&in.value,0,TRUE,DUPLICATE_SAME_ACCESS),"inherit the one input pipe");
      checked(DuplicateHandle(self,srcout,self,&out.value,0,TRUE,DUPLICATE_SAME_ACCESS),"inherit the one output pipe");
      const auto srcerr=GetStdHandle(STD_ERROR_HANDLE);
      require(GetFileType(srcerr)==FILE_TYPE_PIPE,"guardian diagnostics are fixture-only pipe");
      checked(DuplicateHandle(self,srcerr,self,&err.value,0,TRUE,DUPLICATE_SAME_ACCESS),"inherit only exact diagnostics pipe");
      allowed={in.value,out.value,err.value};
      SIZE_T size=0;
      InitializeProcThreadAttributeList(nullptr,1,0,&size);
      require(size>0 && size<=16384,"bounded inherit allowlist");
      attr.bytes.resize(size);
      auto p=reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attr.bytes.data());
      checked(InitializeProcThreadAttributeList(p,1,0,&size),"initialize explicit inherit allowlist");
      attr.list=p;
      checked(UpdateProcThreadAttribute(p,0,PROC_THREAD_ATTRIBUTE_HANDLE_LIST,allowed.data(),
        sizeof(allowed),nullptr,nullptr),"only inherit fixed pipe handles");
      launch.lpAttributeList=p;
      launch.StartupInfo.dwFlags=STARTF_USESTDHANDLES;
      launch.StartupInfo.hStdInput=in.value;launch.StartupInfo.hStdOutput=out.value;launch.StartupInfo.hStdError=err.value;
      flags|=EXTENDED_STARTUPINFO_PRESENT|CREATE_NO_WINDOW;
    }
    PROCESS_INFORMATION pi{};
    checked(CreateProcessW(image.c_str(),argv.empty()?nullptr:argv.data(),nullptr,nullptr,pipes?TRUE:FALSE,
      flags,envblock.data(),cwd.c_str(),&launch.StartupInfo,&pi),"create child under pre-user-mode stock debug stop");
    process.value=pi.hProcess;thread.value=pi.hThread;pid=pi.dwProcessId;tid=pi.dwThreadId;debugged=true;
    checked(DebugSetProcessKillOnExit(TRUE),"fail closed if owned launch controller exits");
    checked(AssignProcessToJobObject(job.value,process.value),"own child in nested kill-on-close job without breakaway");
  }
  void admit(HANDLE verified,const std::wstring& expected_hash) {
    checked(WaitForDebugEvent(&event,1800),"bounded pre-user-mode image event");
    pending=true;
    require(event.dwDebugEventCode==CREATE_PROCESS_DEBUG_EVENT && event.dwProcessId==pid && event.dwThreadId==tid,
      "exact owned child create event");
    require(SuspendThread(thread.value)==0,"explicit suspend while owned event held");
    Handle file(event.u.CreateProcessInfo.hFile);
    event.u.CreateProcessInfo.hFile=nullptr;
    require(file.value && file.value!=INVALID_HANDLE_VALUE && GetProcessId(event.u.CreateProcessInfo.hProcess)==pid,
      "owned kernel image handle");
    require(same_identity(check_object(verified,false,true),check_object(file.value,false,true)) &&
      hash(file.value)==expected_hash,"same exact held file ID and sealed image bytes");
    ack();
    checked(DebugActiveProcessStop(pid),"detach while child remains explicitly suspended");
    debugged=false;
    BOOL present=TRUE;
    checked(CheckRemoteDebuggerPresent(process.value,&present),"query actual debugger detach");
    require(!present,"no debugger present on admitted child");
  }
  void resume(){require(ResumeThread(thread.value)==1,"resume only the exact independently suspended child");}
  void join_helper() {
    require(WaitForSingleObject(process.value,16000)==WAIT_OBJECT_0,"join bounded verified helper");
    DWORD status=0;
    checked(GetExitCodeProcess(process.value,&status),"owned helper exit");
    require(status==0,"sealed helper positively completed");
    joined=true;
  }
  void stop_browser(){
    checked(TerminateJobObject(job.value,92),"terminate only owned browser job");
    require(WaitForSingleObject(process.value,3000)==WAIT_OBJECT_0,"join exact owned browser process");
    const auto deadline=GetTickCount64()+2000;
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION jobinfo{};
    do {
      checked(QueryInformationJobObject(job.value,JobObjectBasicAccountingInformation,&jobinfo,
        static_cast<DWORD>(sizeof(jobinfo)),nullptr),"query owned child job");
      if(!jobinfo.ActiveProcesses){joined=true;return;}
      Sleep(10);
    }while(GetTickCount64()<deadline);
    throw Failure{"owned job had an unjoined child",0};
  }
  ~VerifiedChild(){
    if(joined || !process.value || process.value==INVALID_HANDLE_VALUE)return;
    if(job.value && job.value!=INVALID_HANDLE_VALUE)TerminateJobObject(job.value,93);
    TerminateProcess(process.value,93);
    if(pending){
      close_event_file(event);
      ContinueDebugEvent(event.dwProcessId,event.dwThreadId,DBG_CONTINUE);
    }
    if(debugged && pid)DebugActiveProcessStop(pid);
    WaitForSingleObject(process.value,2000);
  }
};


static std::wstring process_environment(const std::vector<std::pair<std::wstring,std::wstring>>& entries) {
  std::wstring result;
  for(const auto& [name,value]:entries){
    require(!name.empty() && name.find(L'=')==std::wstring::npos && value.find(L'\0')==std::wstring::npos,
      "fixed bounded private child environment");
    result+=name+L"="+value;result.push_back(L'\0');
  }
  result.push_back(L'\0');
  require(result.size()<4096,"finite private child environment");
  return result;
}
static std::wstring decimal(std::wstring_view value) {
  require(value.size()>0 && value.size()<=20,"bounded decimal control");
  for(const wchar_t c:value)require(c>=L'0' && c<=L'9',"decimal control");
  return std::wstring(value);
}
static std::wstring fixture_home() {
  const auto local=profile_local();
  const auto home=env(L"CHVM_PRIVATE_VALIDATION_HOME");
  constexpr std::wstring_view suffix=L"\\browser home";
  require(home.starts_with(local+L"\\") && home.ends_with(suffix) &&
    home.size()>local.size()+1+suffix.size(),"exact private stock fixture home");
  require(fixture_name(home.substr(local.size()+1,home.size()-local.size()-1-suffix.size())),
    "fixed private scratch leaf");
  return home;
}
static std::wstring find_package(const std::wstring& home){
  return home.substr(0,home.find_last_of(L'\\'))+L"\\offline consumer\\node_modules\\chvm\\dist";
}
static bool valid_nonce(std::string_view value){
  if(value.size()!=32)return false;
  for(const auto c:value)if(!(c>='0'&&c<='9')&&!(c>='a'&&c<='f'))return false;
  return true;
}
static std::string bounded_frame(DWORD duration) {
  const HANDLE pipe=GetStdHandle(STD_INPUT_HANDLE);
  require(pipe && pipe!=INVALID_HANDLE_VALUE && GetFileType(pipe)==FILE_TYPE_PIPE,"one bounded input pipe");
  const auto done=GetTickCount64()+duration;
  std::string line;
  while(GetTickCount64()<done){
    DWORD avail=0;
    checked(PeekNamedPipe(pipe,nullptr,0,nullptr,&avail,nullptr),"parent input pipe still present");
    if(!avail){Sleep(3);continue;}
    char byte{};DWORD got=0;
    checked(ReadFile(pipe,&byte,1,&got,nullptr),"read one parent byte");
    require(got==1 && line.size()<64,"parent input bounded");
    if(byte=='\n')return line;
    require(byte>=' '&&byte<='~',"fixed ASCII frame");
    line+=byte;
  }
  throw Failure{"bounded parent pipe deadline",0};
}


#ifdef CHVM_M70_BROWSER
template<class T>struct WfpPointer {
  T* value{};
  ~WfpPointer(){if(value)FwpmFreeMemory0(reinterpret_cast<void**>(&value));}
};
struct WfpReader {
  HANDLE value{};
  WfpReader(){require(FwpmEngineOpen0(nullptr,RPC_C_AUTHN_WINNT,nullptr,nullptr,&value)==ERROR_SUCCESS,"read live local WFP policy");}
  ~WfpReader(){if(value)FwpmEngineClose0(value);}
};
static bool same_blob(const FWP_BYTE_BLOB* a,const FWP_BYTE_BLOB* b){
  return a && b && a->data && b->data && a->size==b->size && a->size>0 && a->size<=4096 &&
    std::memcmp(a->data,b->data,a->size)==0;
}
static void verified_block(HANDLE engine,UINT64 id,const GUID& layer,const FWP_BYTE_BLOB* app,
                           bool address,bool exact_local,UINT16 restricted_port) {
  WfpPointer<FWPM_FILTER0> rule;
  require(FwpmFilterGetById0(engine,id,&rule.value)==ERROR_SUCCESS && rule.value &&
     rule.value->filterId==id && IsEqualGUID(rule.value->layerKey,layer) &&
     rule.value->action.type==FWP_ACTION_BLOCK && (rule.value->flags&FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT) &&
     rule.value->numFilterConditions==(address ? (exact_local ? 3u:2u):1u),
     "exact active terminating rule within owned lease");
  bool found_app=false, found_addr=!address, found_port=!exact_local;
  for(UINT32 i=0;i<rule.value->numFilterConditions;++i){
    const auto& c=rule.value->filterCondition[i];const auto& v=c.conditionValue;
    if(IsEqualGUID(c.fieldKey,FWPM_CONDITION_ALE_APP_ID) && c.matchType==FWP_MATCH_EQUAL &&
       v.type==FWP_BYTE_BLOB_TYPE && same_blob(v.byteBlob,app))found_app=true;
    if(IsEqualGUID(c.fieldKey,FWPM_CONDITION_IP_REMOTE_ADDRESS) && address &&
       c.matchType==(exact_local?FWP_MATCH_EQUAL:FWP_MATCH_NOT_EQUAL) && v.type==FWP_UINT32 &&
       v.uint32==0x7f000001)found_addr=true;
    if(IsEqualGUID(c.fieldKey,FWPM_CONDITION_IP_REMOTE_PORT) && exact_local &&
       c.matchType==FWP_MATCH_NOT_EQUAL && v.type==FWP_UINT16 && v.uint16==restricted_port)found_port=true;
  }
  require(found_app && found_addr && found_port,"exact scoped application/port block conditions");
}
static UINT16 fixture_port(){
  const auto encoded=decimal(env(L"CHVM_M70_PORT"));
  require(encoded.size()<=5,"finite fixture port");
  const auto value=std::stoul(encoded);
  require(value>=1024 && value<=65535,"privileged or invalid fixture port");
  return static_cast<UINT16>(value);
}
static void check_lease(const std::wstring& app,UINT16 port){
  const auto raw=env(L"CHVM_M70_LEASE");
  std::array<UINT64,9> ids{};
  size_t at=0;
  for(size_t i=0;i<ids.size();++i){
    const auto next=raw.find(L',',at);
    require((next==std::wstring::npos)==(i==ids.size()-1),"exact lease identifier count");
    const auto num=decimal(raw.substr(at,next==std::wstring::npos?raw.size()-at:next-at));
    ids[i]=std::stoull(num);
    require(ids[i]>0,"positive owned lease identifier");
    if(next!=std::wstring::npos)at=next+1;
  }
  WfpReader engine;
  const std::array<const wchar_t*,3> names{L"chrome.exe",L"interactive_ui_tests.exe",L"notification_helper.exe"};
  for(size_t i=0;i<names.size();++i){
    WfpPointer<FWP_BYTE_BLOB> identity;
    require(FwpmGetAppIdFromFileName0((app+L"\\"+names[i]).c_str(),&identity.value)==ERROR_SUCCESS &&
      same_blob(identity.value,identity.value),"derive exact held installed image application ID");
    verified_block(engine.value,ids[3*i],FWPM_LAYER_ALE_AUTH_CONNECT_V4,identity.value,true,false,port);
    verified_block(engine.value,ids[3*i+1],FWPM_LAYER_ALE_AUTH_CONNECT_V4,identity.value,true,true,port);
    verified_block(engine.value,ids[3*i+2],FWPM_LAYER_ALE_AUTH_CONNECT_V6,identity.value,false,false,port);
  }
}
#endif


#ifdef CHVM_M70_BROWSER
static void run() {
  const auto check=bounded_frame(1200);
  require(check.starts_with("CHECK ") && valid_nonce(std::string_view(check).substr(6)),"fixed private browser request");
  const auto nonce=check.substr(6);
  const auto home=fixture_home();
  const auto local=profile_local();
  const auto scratch_name=home.substr(local.size()+1,home.size()-local.size()-1-std::wstring_view(L"\\browser home").size());
  const auto fport=fixture_port();
  Handle token;
  checked(OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token.value),"current browser controller token");
  const auto owner_literal=token_sid(token.value);
  PSID sid=nullptr;
  checked(ConvertStringSidToSidW(owner_literal.c_str(),&sid),"actual process user");
  OwnedLocal ownership;ownership.value=sid;
  bool admitted=false;
  const auto stock=open_path(local,sid,admitted);
  require(admitted,"stock LocalAppData owner and NTFS path");
  const auto vol=check_object(stock.front().value,true);
  const auto scratch=admitted_directory(stock.back().value,scratch_name,sid,vol);
  const auto apphome=admitted_directory(scratch.value,L"browser home",sid,vol);
  const auto installs=admitted_directory(apphome.value,L"installs",sid,vol);
  const auto app=admitted_directory(installs.value,L"70.0.3538.0",sid,vol);
  const auto app_path=home+L"\\installs\\70.0.3538.0";
  const auto image=app_path+L"\\chrome.exe";
  const auto bundle=runtime_files(app.value,sid,vol);
  check_bytes(bundle);
  size_t exact_index=0;
  while(exact_index<std::size(kFiles) && std::wstring_view(kFiles[exact_index].name)!=L"chrome.exe")++exact_index;
  require(exact_index<std::size(kFiles),"exact held browser executable slot");
  const auto expected_hash=std::wstring(kFiles[exact_index].sha,kFiles[exact_index].sha+64);

  auto original=relative(apphome.value,L"profiles",rd_dir,share_read_write,nt_open);
  auto paths=relative(apphome.value,L"profiles",rd_dir|FILE_ADD_SUBDIRECTORY,share_read_write,nt_open);
  require(same_identity(check_object(paths.value,true),check_object(original.value,true)) &&
      same_volume(check_object(paths.value,true),vol),"exact held profiles parent");
  private_inherited(paths.value,sid);
  const auto name=new_leaf();
  const auto path=home+L"\\profiles\\"+name;
  const auto rule=L"O:"+owner_literal+L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;"+owner_literal+L")";
  PSECURITY_DESCRIPTOR sd=nullptr;
  OwnedLocal descriptor;
  checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(rule.c_str(),SDDL_REVISION_1,&sd,nullptr),
    "exact new owner/SYSTEM private profile");
  descriptor.value=sd;
  const auto profile=relative(paths.value,name.c_str(),rd_dir,share_read_write,nt_create,sd,true);
  require(same_volume(check_object(profile.value,true),vol),"exact same volume new profile");
  check_private(profile.value,sid);
  // The only website route is the controller's already-owned 127.0.0.1 fixture.
  const auto endpoint=L"http://127.0.0.1:"+std::to_wstring(fport);
  const auto argv=L"\""+image+L"\" \"--user-data-dir="+path+L"\" --no-first-run --no-default-browser-check"+
    L" --disable-background-networking --disable-component-update --disable-quic"+
    L" --proxy-server="+endpoint+L" --proxy-bypass-list=127.0.0.1"+
    L" \"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1\" "+endpoint+L"/fixture";
  check_lease(app_path,fport); // before even creating the browser process
  VerifiedChild browser;
  browser.spawn(image,argv,app_path,process_environment({
    {L"LOCALAPPDATA",local},{L"PATH",L"C:\\Windows\\System32;C:\\Windows"},
    {L"SystemRoot",L"C:\\Windows"},{L"TEMP",path},{L"TMP",path},
    {L"USERPROFILE",env(L"USERPROFILE")},{L"WINDIR",L"C:\\Windows"}
  }),false);
  browser.admit(bundle[exact_index].value,expected_hash);
  check_lease(app_path,fport); // after kernel binding and detach, while still independently suspended
  browser.resume();
  std::string wire_name;
  for(const wchar_t c:name) {
    require((c>=L'a' && c<=L'z') || (c>=L'0' && c<=L'9') || c==L'-',"exact ASCII profile marker");
    wire_name.push_back(static_cast<char>(c));
  }
  std::cout<<"READY "<<nonce<<" "<<browser.pid<<" "<<wire_name<<"\n"<<std::flush;
  require(bounded_frame(11500)=="CLOSE "+nonce,"only matching managed fixture cleanup command may complete");
  browser.stop_browser();
  std::cout<<"DONE "<<nonce<<"\n"<<std::flush;
}
#else
#include "browser-helper.seal.h"
static void run(){
  const auto home=fixture_home();
  const auto dist=find_package(home);
  const auto helper=dist+L"\\m70-native.exe";
  Handle token;
  checked(OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token.value),"guardian process token");
  PSID sid=nullptr; OwnedLocal ownership;
  checked(ConvertStringSidToSidW(token_sid(token.value).c_str(),&sid),"actual guardian user SID");
  ownership.value=sid;
  bool admitted=false;
  const auto package=open_path(dist,sid,admitted);
  require(admitted,"direct held private npm consumer path");
  auto sealed=relative(package.back().value,L"m70-native.exe",rd_file,FILE_SHARE_READ,nt_open);
  require(same_volume(check_object(sealed.value,false,true),check_object(package.front().value,true)),
    "single-link sealed helper stays on shelf");
  private_inherited(sealed.value,sid);
  require(hash(sealed.value)==expected_helper_sha,"exact reviewed compiled helper bytes");
  VerifiedChild worker;
  worker.spawn(helper,L"",dist,process_environment({
    {L"CHVM_M70_LEASE",env(L"CHVM_M70_LEASE")},{L"CHVM_M70_PORT",env(L"CHVM_M70_PORT")},
    {L"CHVM_PRIVATE_VALIDATION_HOME",home},{L"SystemRoot",L"C:\\Windows"},
    {L"USERPROFILE",env(L"USERPROFILE")},{L"WINDIR",L"C:\\Windows"}
  }),true);
  worker.admit(sealed.value,expected_helper_sha);
  worker.resume();
  worker.join_helper();
}
#endif
int wmain(int argc,const wchar_t*[]) {
  try { require(argc==1,"zero helper arguments");run();return 0; }
  catch(const Failure& f){std::cerr<<"Private managed M70 refused: "<<f.stage<<" ("<<f.code<<")\n";return 1;}
  catch(...){std::cerr<<"Private managed M70 refused invalid fixture state.\n";return 1;}
}
