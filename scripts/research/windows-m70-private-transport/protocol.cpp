
// The installed helper has no command modes and can never start a browser.
// Bounded fixed pipes; never accept commands, URLs, browser args, or arbitrary paths.
static std::string read_frame(DWORD timeout) {
  const HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  require(input && input != INVALID_HANDLE_VALUE && GetFileType(input) == FILE_TYPE_PIPE, "bounded pipe input");
  const ULONGLONG end = GetTickCount64() + timeout;
  std::string data;
  while (GetTickCount64() < end) {
    DWORD available = 0;
    checked(PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr), "bounded pipe closed");
    if (!available) { Sleep(3); continue; }
    char value{};
    DWORD n = 0;
    checked(ReadFile(input, &value, 1, &n, nullptr), "read bounded pipe");
    require(n == 1 && data.size() < 60, "bounded pipe data");
    if (value == '\n') return data;
    require(value >= ' ' && value <= '~', "fixed pipe encoding");
    data += value;
  }
  throw Failure{"bounded pipe deadline", 0};
}
static bool nonce_ok(std::string_view text) {
  if (text.size() != 32) return false;
  for (const auto c : text)
    if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
  return true;
}
static bool absent(HANDLE dir, const std::wstring& leaf) {
  try {
    static_cast<void>(relative(dir, leaf.c_str(), FILE_READ_ATTRIBUTES, share_read_write, nt_open));
  } catch (const Failure& f) {
    return std::string_view(f.stage) == "native single-leaf open" && f.code == 0xC0000034U;
  }
  return false;
}
static void fixture_protocol() {
  const HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  require(output && output != INVALID_HANDLE_VALUE && GetFileType(output) == FILE_TYPE_PIPE, "bounded pipe output");
  const auto start = read_frame(1200);
  require(start.starts_with("CHECK ") && nonce_ok(std::string_view(start).substr(6)), "fixed initial frame");
  const auto nonce = start.substr(6);

  Handle token;
  checked(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "process token");
  const auto literal = token_sid(token.value);
  OwnedLocal owner;
  PSID sid = nullptr;
  checked(ConvertStringSidToSidW(literal.c_str(), &sid), "exact process user SID");
  owner.value = sid;
  const auto stock = profile_local();
  const auto home_path = env(L"CHVM_PRIVATE_VALIDATION_HOME");
  constexpr std::wstring_view suffix = L"\\browser home";
  require(home_path.starts_with(stock + L"\\") && home_path.ends_with(suffix) &&
    home_path.size() > stock.size() + 1 + suffix.size(), "direct private home shape");
  const auto leaf = home_path.substr(stock.size()+1,home_path.size()-stock.size()-1-suffix.size());
  require(fixture_name(leaf), "private package home admission only");

  bool admitted = false;
  auto held = open_path(stock, sid, admitted);
  require(admitted, "stock LocalAppData read-only ancestry admission");
  const auto volume = check_object(held.front().value,true);
  auto scratch = admitted_directory(held.back().value,leaf,sid,volume);
  auto home = admitted_directory(scratch.value,L"browser home",sid,volume);
  auto installs = admitted_directory(home.value,L"installs",sid,volume);
  auto app = admitted_directory(installs.value,L"70.0.3538.0",sid,volume);
  const auto files = runtime_files(app.value,sid,volume);
  check_bytes(files);

  auto original = relative(home.value,L"profiles",rd_dir,share_read_write,nt_open);
  auto profiles = relative(home.value,L"profiles",rd_dir | FILE_ADD_SUBDIRECTORY,share_read_write,nt_open);
  const auto id = check_object(profiles.value,true);
  require(same_volume(volume,id) && same_identity(id,check_object(original.value,true)),
    "exact held profiles directory");
  private_inherited(profiles.value,sid);
  // These are live on both sides of the pipe handoff. Nothing launches at either side.
  const auto profile_leaf = new_leaf();
  const auto rule = L"O:" + literal + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + literal + L")";
  OwnedLocal descriptor;
  PSECURITY_DESCRIPTOR sd = nullptr;
  checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(rule.c_str(),SDDL_REVISION_1,&sd,nullptr),
    "exact private profile descriptor");
  descriptor.value = sd;
  {
    auto profile = relative(profiles.value,profile_leaf.c_str(),FILE_READ_ATTRIBUTES|READ_CONTROL|DELETE,
      0,nt_create,sd,true,delete_on_close);
    require(same_volume(volume,check_object(profile.value,true)), "private profile volume");
    check_private(profile.value,sid);
    std::cout << "READY " << nonce << "\n" << std::flush;
    require(read_frame(1400) == "CLOSE " + nonce, "only cleanup acknowledgement permitted");
  }
  require(absent(profiles.value,profile_leaf), "private profile was removed");
  std::cout << "DONE " << nonce << "\n" << std::flush;
}

int wmain(int argc, const wchar_t*[]) {
  try {
    require(argc == 1, "zero arguments");
    fixture_protocol();
    return 0;
  } catch (const Failure&) {
    // No path contents, protocol input or system IDs leave the helper.
    return 1;
  }
}
