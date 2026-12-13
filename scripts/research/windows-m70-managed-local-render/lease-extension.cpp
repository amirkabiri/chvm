
  wchar_t app_path[512]{},port_encoded[10]{};
  const DWORD path_len=GetEnvironmentVariableW(L"CHVM_M70_BLOCK_APP",app_path,512);
  const DWORD port_len=GetEnvironmentVariableW(L"CHVM_M70_BLOCK_PORT",port_encoded,10);
  need(path_len>0 && path_len<512 && port_len>0 && port_len<6,"fixed managed lease scope");
  const auto p=std::stoul(port_encoded);
  need(p>=1024 && p<=65535,"unprivileged owned loopback fixture port");
  const auto chosen=static_cast<UINT16>(p);
  const std::wstring root(app_path,path_len);
  need(root.ends_with(L"\\browser home\\installs\\70.0.3538.0"),"exact managed application path");
  const std::array<const wchar_t*,3> owned_names{L"chrome.exe",L"interactive_ui_tests.exe",L"notification_helper.exe"};
  std::array<UINT64,9> lease{};
  for(size_t i=0;i<owned_names.size();++i){
    const auto exact=root+L"\\"+owned_names[i];
    const auto attr=GetFileAttributesW(exact.c_str());
    need(attr!=INVALID_FILE_ATTRIBUTES && !(attr&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)),
      "only installed regular known browser images");
    WfpMem<FWP_BYTE_BLOB> image;
    wfp(FwpmGetAppIdFromFileName0(exact.c_str(),&image.value),"derive owned exact browser application ID");
    auto condition=app;condition.conditionValue.byteBlob=image.value;
    std::array outside_browser{condition,value_condition(FWPM_CONDITION_IP_REMOTE_ADDRESS,FWP_MATCH_NOT_EQUAL,v4loop,false)};
    std::array alternate_browser{condition,value_condition(FWPM_CONDITION_IP_REMOTE_ADDRESS,eq,v4loop,false),
                         value_condition(FWPM_CONDITION_IP_REMOTE_PORT,FWP_MATCH_NOT_EQUAL,chosen,true)};
    lease[3*i]=block(engine.value,FWPM_LAYER_ALE_AUTH_CONNECT_V4,sub.subLayerKey,outside_browser.data(),2);
    lease[3*i+1]=block(engine.value,FWPM_LAYER_ALE_AUTH_CONNECT_V4,sub.subLayerKey,alternate_browser.data(),3);
    lease[3*i+2]=block(engine.value,FWPM_LAYER_ALE_AUTH_CONNECT_V6,sub.subLayerKey,&condition,1);
  }
  std::cout<<"LEASE ";
  for(size_t i=0;i<lease.size();++i)std::cout<<(i?",":"")<<lease[i];
  std::cout<<"\n"<<std::flush;
  const HANDLE control=GetStdHandle(STD_INPUT_HANDLE);
  need(control && control!=INVALID_HANDLE_VALUE && GetFileType(control)==FILE_TYPE_PIPE,"lease requires parent pipe");
  const auto until=GetTickCount64()+23000;
  bool released=false;
  while(GetTickCount64()<until){
    DWORD available=0;
    need(PeekNamedPipe(control,nullptr,0,nullptr,&available,nullptr)!=FALSE,"owned lease parent pipe");
    if(!available){Sleep(5);continue;}
    char byte=0;DWORD got=0;
    need(ReadFile(control,&byte,1,&got,nullptr)!=FALSE && got==1 && byte=='Q',"exact release after joined browser");
    released=true;break;
  }
  need(released,"fixture lease expired without observed managed cleanup");
