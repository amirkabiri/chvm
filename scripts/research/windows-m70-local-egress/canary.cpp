// Stock test-only Windows Filtering Platform canary; no browser.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <initguid.h>
#include <fwpmu.h>
#include <rpc.h>
#include <objbase.h>
#include <array>
#include <cstring>
#include <iostream>
#include <string>
#include <string_view>

struct Failure{const char* phase; DWORD code;};
static void need(bool pass,const char* phase,DWORD code=0){if(!pass)throw Failure{phase,code};}
static void wfp(DWORD code,const char* phase){need(code==ERROR_SUCCESS,phase,code);}
static std::wstring env(const wchar_t* name){
  wchar_t text[512]{};
  const DWORD size=GetEnvironmentVariableW(name,text,512);
  need(size>0 && size<512,"owned Windows fixture context");
  return std::wstring(text,size);
}
static constexpr UINT32 v4loop=0x7f000001;  // 127.0.0.1
static constexpr UINT32 test_net=0xc633644b; // 198.51.100.75, TEST-NET-2 (no live endpoint)
static constexpr UINT16 reserved_port=43871;
struct Wsa{
  Wsa(){WSADATA data{};need(WSAStartup(MAKEWORD(2,2),&data)==0,"stock Winsock");}
  ~Wsa(){WSACleanup();}
};
struct Socket{
  SOCKET value=INVALID_SOCKET;
  explicit Socket(SOCKET s=INVALID_SOCKET):value(s){}
  ~Socket(){if(value!=INVALID_SOCKET)closesocket(value);}
  Socket(const Socket&)=delete;
  Socket& operator=(const Socket&)=delete;
};
struct Engine{
  HANDLE value{};
  explicit Engine(const FWPM_SESSION0* session){
    wfp(FwpmEngineOpen0(nullptr,RPC_C_AUTHN_WINNT,nullptr,session,&value),"local WFP engine");
  }
  void close(){if(value){const auto h=value;value=nullptr;wfp(FwpmEngineClose0(h),"drop only fixture dynamic WFP session");}}
  ~Engine(){if(value)FwpmEngineClose0(value);}
};
template<class T>struct WfpMem{
  T* value{};
  ~WfpMem(){if(value)FwpmFreeMemory0(reinterpret_cast<void**>(&value));}
};
struct Handle{
  HANDLE value{};
  ~Handle(){if(value)CloseHandle(value);}
};
struct Subscription{
  HANDLE engine{},value{};
  ~Subscription(){if(value)FwpmNetEventUnsubscribe0(engine,value);}
};
static bool blob(const FWP_BYTE_BLOB* a,const FWP_BYTE_BLOB* b){
  return a && b && a->data && b->data && a->size==b->size && a->size>0 && a->size<=4096 &&
    std::memcmp(a->data,b->data,a->size)==0;
}
static UINT16 listen(Socket& socket){
  sockaddr_in a{};
  a.sin_family=AF_INET; a.sin_addr.s_addr=htonl(v4loop);
  need(socket.value!=INVALID_SOCKET,"owned loopback listener socket",WSAGetLastError());
  need(bind(socket.value,reinterpret_cast<const sockaddr*>(&a),static_cast<int>(sizeof(a)))==0,"bind loopback only",WSAGetLastError());
  need(::listen(socket.value,1)==0,"listen loopback only",WSAGetLastError());
  int length=static_cast<int>(sizeof(a));
  need(getsockname(socket.value,reinterpret_cast<sockaddr*>(&a),&length)==0 &&
       ntohl(a.sin_addr.s_addr)==v4loop,"identify owned IPv4 listener",WSAGetLastError());
  return ntohs(a.sin_port);
}
static int connect_bounded(const Socket& socket,UINT32 address,UINT16 port){
  need(socket.value!=INVALID_SOCKET,"create controlled test socket",WSAGetLastError());
  u_long nonblocking=1;
  need(ioctlsocket(socket.value,FIONBIO,&nonblocking)==0,"bound canary socket",WSAGetLastError());
  sockaddr_in a{};
  a.sin_family=AF_INET; a.sin_addr.s_addr=htonl(address); a.sin_port=htons(port);
  if(connect(socket.value,reinterpret_cast<const sockaddr*>(&a),static_cast<int>(sizeof(a)))==0) return 0;
  const auto first=WSAGetLastError();
  if(first!=WSAEWOULDBLOCK && first!=WSAEINPROGRESS) return first;
  fd_set writable{},errors{};
  FD_SET(socket.value,&writable);FD_SET(socket.value,&errors);
  timeval timeout{1,0};
  if(select(0,nullptr,&writable,&errors,&timeout)<=0) return WSAETIMEDOUT;
  int error=0, length=static_cast<int>(sizeof(error));
  return getsockopt(socket.value,SOL_SOCKET,SO_ERROR,reinterpret_cast<char*>(&error),&length)==0?
    error:WSAGetLastError();
}
static void positive(const Socket& server,UINT16 port){
  Socket client(socket(AF_INET,SOCK_STREAM,IPPROTO_TCP));
  need(connect_bounded(client,v4loop,port)==0,"approved loopback TCP connection");
  fd_set pending{};FD_SET(server.value,&pending);
  timeval wait{1,0};
  need(select(0,&pending,nullptr,nullptr,&wait)==1,"owned loopback listener received the connection");
  Socket child(accept(server.value,nullptr,nullptr));
  need(child.value!=INVALID_SOCKET,"accept owned loopback connection",WSAGetLastError());
  DWORD timeout=1000;
  need(setsockopt(child.value,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<const char*>(&timeout),static_cast<int>(sizeof(timeout)))==0,
    "bound loopback receive",WSAGetLastError());
  char actual=0;
  need(send(client.value,"X",1,0)==1 && recv(child.value,&actual,1,0)==1 && actual=='X',
    "fixed one-byte loopback challenge");
}
static FWP_MATCH_TYPE eq=FWP_MATCH_EQUAL;
static FWPM_FILTER_CONDITION0 value_condition(const GUID& key,FWP_MATCH_TYPE mode,UINT32 value, bool port){
  FWPM_FILTER_CONDITION0 c{};
  c.fieldKey=key;c.matchType=mode;
  c.conditionValue.type=port ? FWP_UINT16 : FWP_UINT32;
  if(port) c.conditionValue.uint16=static_cast<UINT16>(value);
  else c.conditionValue.uint32=value;
  return c;
}
static UINT64 block(HANDLE engine,const GUID& layer,const GUID& sublayer,
                   FWPM_FILTER_CONDITION0* conditions,UINT32 count) {
  FWPM_FILTER0 rule{};
  rule.displayData.name=const_cast<wchar_t*>(L"chvm disposable fixture: add deny only");
  rule.layerKey=layer;rule.subLayerKey=sublayer;rule.weight.type=FWP_EMPTY;
  rule.flags=FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT;
  rule.action.type=FWP_ACTION_BLOCK; rule.numFilterConditions=count;rule.filterCondition=conditions;
  UINT64 id=0;
  wfp(FwpmFilterAdd0(engine,&rule,nullptr,&id),"install owned terminating BLOCK filter");
  WfpMem<FWPM_FILTER0> check;
  wfp(FwpmFilterGetById0(engine,id,&check.value),"look up installed effective fixture filter");
  need(check.value && check.value->filterId==id && IsEqualGUID(check.value->layerKey,layer) &&
    IsEqualGUID(check.value->subLayerKey,sublayer) && check.value->action.type==FWP_ACTION_BLOCK &&
    check.value->numFilterConditions==count,"confirm same active exact filter");
  for (UINT32 i=0;i<count;i++) {
    bool found=false;
    for (UINT32 j=0;j<count;j++) {
      const auto& seen=check.value->filterCondition[j];const auto& expected=conditions[i];
      if(!IsEqualGUID(seen.fieldKey,expected.fieldKey)||seen.matchType!=expected.matchType||
         seen.conditionValue.type!=expected.conditionValue.type) continue;
      switch (seen.conditionValue.type) {
      case FWP_BYTE_BLOB_TYPE: found=blob(seen.conditionValue.byteBlob,expected.conditionValue.byteBlob);break;
      case FWP_UINT16: found=seen.conditionValue.uint16==expected.conditionValue.uint16;break;
      case FWP_UINT32: found=seen.conditionValue.uint32==expected.conditionValue.uint32;break;
      default:break;
      }
      if(found) break;
    }
    need(found,"confirm exact app/remote conditions on active block");
  }
  return id;
}

struct Drop {
  FWP_BYTE_BLOB* image;
  UINT16 layer,other_port;
  UINT64 external_id,other_loopback_id;
  HANDLE out_signal,loop_signal;
};
static void CALLBACK event_received(void* raw,const FWPM_NET_EVENT1* event){
  if(!event || event->type!=FWPM_NET_EVENT_TYPE_CLASSIFY_DROP || !event->classifyDrop)return;
  const auto& c=*static_cast<Drop*>(raw);
  const auto& h=event->header;
  constexpr UINT32 required=FWPM_NET_EVENT_FLAG_APP_ID_SET|FWPM_NET_EVENT_FLAG_REMOTE_ADDR_SET|
    FWPM_NET_EVENT_FLAG_REMOTE_PORT_SET|FWPM_NET_EVENT_FLAG_IP_PROTOCOL_SET;
  if((h.flags&required)!=required || h.ipVersion!=FWP_IP_VERSION_V4 ||
     h.ipProtocol!=IPPROTO_TCP || !blob(&h.appId,c.image) ||
     event->classifyDrop->layerId!=c.layer) return;
  if(h.remoteAddrV4==test_net && h.remotePort==reserved_port &&
     event->classifyDrop->filterId==c.external_id) SetEvent(c.out_signal);
  if(h.remoteAddrV4==v4loop && h.remotePort==c.other_port &&
     event->classifyDrop->filterId==c.other_loopback_id) SetEvent(c.loop_signal);
}
static void run(){
  need(env(L"GITHUB_ACTIONS")==L"true" && env(L"GITHUB_REPOSITORY")==L"amirkabiri/chvm" &&
    env(L"RUNNER_OS")==L"Windows" && env(L"RUNNER_ARCH")==L"X64" &&
    env(L"GITHUB_EVENT_NAME")==L"pull_request","owner-run stock disposable Windows only");
  wchar_t file[512]{};
  const DWORD module_length=GetModuleFileNameW(nullptr,file,512);
  need(module_length>0 && module_length<512,"exact owned canary image path");
  const auto tmp=env(L"RUNNER_TEMP");
  const auto source=std::wstring_view(file,module_length);
  need(source.size()>tmp.size()+1 && source[tmp.size()]==L'\\' &&
       CompareStringOrdinal(source.data(),static_cast<int>(tmp.size()),tmp.c_str(),
         static_cast<int>(tmp.size()),TRUE)==CSTR_EQUAL &&
       source.ends_with(L"\\wfp-local-canary.exe"),"owned disposable canary image only");

  Wsa ws;
  Socket allowed(socket(AF_INET,SOCK_STREAM,IPPROTO_TCP));
  Socket other(socket(AF_INET,SOCK_STREAM,IPPROTO_TCP));
  const UINT16 port_ok=listen(allowed), port_other=listen(other);
  need(port_ok!=port_other && port_other!=reserved_port && port_ok!=reserved_port,"separate fixture ports");

  FWPM_SESSION0 setup{};
  need(CoCreateGuid(&setup.sessionKey)==S_OK,"dynamic session identity");
  setup.flags=FWPM_SESSION_FLAG_DYNAMIC;
  setup.txnWaitTimeoutInMSec=1000;
  Engine engine(&setup);
  WfpMem<FWP_VALUE0> collect;
  wfp(FwpmEngineGetOption0(engine.value,FWPM_ENGINE_COLLECT_NET_EVENTS,&collect.value),"read existing WFP event collection");
  need(collect.value && collect.value->type==FWP_UINT32 && collect.value->uint32==1,
    "stock event collection must already be enabled");
  WfpMem<FWPM_LAYER0> connect;
  wfp(FwpmLayerGetByKey0(engine.value,&FWPM_LAYER_ALE_AUTH_CONNECT_V4,&connect.value),"IPv4 connect authorization layer");
  need(connect.value && connect.value->layerId>0,"exact connect authorization layer ID");
  WfpMem<FWP_BYTE_BLOB> identity;
  wfp(FwpmGetAppIdFromFileName0(file,&identity.value),"kernel application ID of owned fixture");
  need(blob(identity.value,identity.value),"bounded exact canary application ID");

  FWPM_SUBLAYER0 sub{};
  need(CoCreateGuid(&sub.subLayerKey)==S_OK,"owned fixture sublayer identity");
  sub.displayData.name=const_cast<wchar_t*>(L"chvm temporary owned canary denies");
  sub.weight=0xEFC0;
  wfp(FwpmSubLayerAdd0(engine.value,&sub,nullptr),"add dynamic owned sublayer, no stock-policy edits");
  FWPM_FILTER_CONDITION0 app{};
  app.fieldKey=FWPM_CONDITION_ALE_APP_ID;app.matchType=FWP_MATCH_EQUAL;
  app.conditionValue.type=FWP_BYTE_BLOB_TYPE; app.conditionValue.byteBlob=identity.value;
  std::array outside{app,value_condition(FWPM_CONDITION_IP_REMOTE_ADDRESS,FWP_MATCH_NOT_EQUAL,v4loop,false)};
  std::array alternate{app,value_condition(FWPM_CONDITION_IP_REMOTE_ADDRESS,eq,v4loop,false),
                       value_condition(FWPM_CONDITION_IP_REMOTE_PORT,FWP_MATCH_NOT_EQUAL,port_ok,true)};
  const auto out_id=block(engine.value,FWPM_LAYER_ALE_AUTH_CONNECT_V4,sub.subLayerKey,outside.data(),2);
  const auto alternate_id=block(engine.value,FWPM_LAYER_ALE_AUTH_CONNECT_V4,sub.subLayerKey,alternate.data(),3);
  const auto v6_id=block(engine.value,FWPM_LAYER_ALE_AUTH_CONNECT_V6,sub.subLayerKey,&app,1);

  Handle canary{CreateEventW(nullptr,TRUE,FALSE,nullptr)},wrong_port{CreateEventW(nullptr,TRUE,FALSE,nullptr)};
  need(canary.value && wrong_port.value,"bounded exact drop notification handles");
  Drop own{identity.value,connect.value->layerId,port_other,out_id,alternate_id,canary.value,wrong_port.value};
  FWPM_NET_EVENT_SUBSCRIPTION0 request{};request.sessionKey=setup.sessionKey;
  Subscription listening{engine.value,nullptr};
  wfp(FwpmNetEventSubscribe0(engine.value,&request,event_received,&own,&listening.value),"subscribe without changing auditing");
  positive(allowed,port_ok);
  Socket outside_attempt(socket(AF_INET,SOCK_STREAM,IPPROTO_TCP));
  Socket other_attempt(socket(AF_INET,SOCK_STREAM,IPPROTO_TCP));
  // No canary is attempted until its exact terminating BLOCK has been read back.
  // Literal TEST-NET and no DNS, credentials, HTTP, or public services.
  const auto blocked=connect_bounded(outside_attempt,test_net,reserved_port);
  need(blocked==WSAEACCES,"reserved non-loopback TCP denied by Winsock",static_cast<DWORD>(blocked));
  need(WaitForSingleObject(canary.value,1800)==WAIT_OBJECT_0,
    "kernel drop for this image and exact installed filter at ALE_AUTH_CONNECT_V4");
  const auto other_block=connect_bounded(other_attempt,v4loop,port_other);
  need(other_block==WSAEACCES,"the other owned loopback TCP port was denied",static_cast<DWORD>(other_block));
  need(WaitForSingleObject(wrong_port.value,1800)==WAIT_OBJECT_0,
    "other loopback port kernel drop at exact connect-authorization filter");
  std::cout<<"IPv4: one loopback fixture port reachable; TEST-NET and other loopback port rejected at TCP connect authorization.\n";
  std::cout<<"Exact per-image terminating IPv6 BLOCK installed/read back; no IPv6 packet or server was used.\n";

  wfp(FwpmNetEventUnsubscribe0(engine.value,listening.value),"detach the owned temporary subscription");
  listening.value=nullptr;
  engine.close();
  Engine check(nullptr);
  for(const auto id:{out_id,alternate_id,v6_id}){
    WfpMem<FWPM_FILTER0> gone;
    need(FwpmFilterGetById0(check.value,id,&gone.value)==FWP_E_FILTER_NOT_FOUND,"verify no owned filter left behind");
  }
  std::cout<<"Dynamic canary filters removed. No browser or live endpoint used.\n";
}
int wmain(int argc,const wchar_t*[]){
  try{need(argc==1,"fixed private fixture invocation");run();return 0;}
  catch(const Failure& f){std::cerr<<"Local egress proof refused: "<<f.phase<<" ("<<f.code<<")\n";return 1;}
}
