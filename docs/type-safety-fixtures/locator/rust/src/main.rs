// Read-only research prototype, not part of the production CLI.
use serde_json::{Value, json};
use std::{env, fs, io::{self, ErrorKind}, path::{Path, PathBuf}, process::ExitCode};

struct Revision<'a>(&'a str);
struct Installed<'a> { revision: Revision<'a>, path: &'a str }

fn digits(s: &str) -> bool { !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) }
fn revision(s: &str) -> bool { digits(s) && !s.starts_with('0') }
fn dotted(s: &str) -> bool { s.split('.').count() == 4 && s.split('.').all(digits) }
fn selected<'a>(label: &str, raw: &'a Value) -> Option<Installed<'a>> {
    let rev = raw.get("revision")?.as_str()?;
    let path = raw.get("path")?.as_str()?;
    (revision(rev) && !path.is_empty() && (dotted(label) || label == rev))
        .then_some(Installed { revision: Revision(rev), path })
}
fn within(root: &Path, child: &Path) -> bool {
    child.strip_prefix(root).is_ok_and(|tail| {
        tail.components().next().is_some() && tail.components().all(|c| matches!(c, std::path::Component::Normal(_)))
    })
}

fn display_path(path: &Path) -> Option<String> {
    let s = path.to_str()?;
    #[cfg(windows)]
    {
        if let Some(tail) = s.strip_prefix(r"\\?\UNC\") { return Some(format!(r"\\{tail}")); }
        if let Some(tail) = s.strip_prefix(r"\\?\") { return Some(tail.to_owned()); }
    }
    Some(s.to_owned())
}

fn read_registry(home: &Path) -> Result<Value, &'static str> {
    let err = "Could not read the installed Chromium registry.";
    match fs::read(home.join("installed.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| err),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(json!({})),
        Err(_) => Err(err),
    }
}
fn locate(query: &str, home: &Path, mac: bool) -> Result<Value, &'static str> {
    let raw = read_registry(home)?;
    let by_label = dotted(query);
    if !by_label && !revision(query) { return Err("Provide an exact installed Chromium revision or full four-part catalog version."); }
    let registry = raw.as_object().ok_or("Invalid installed Chromium registry.")?;
    let mut matches = registry.iter().filter(|(label, rec)| {
        if by_label { label.as_str() == query }
        else { rec.get("revision").and_then(Value::as_str) == Some(query) }
    });
    let (label, raw_entry) = matches.next().ok_or("No installed Chromium snapshot matches the requested selector.")?;
    if matches.next().is_some() { return Err("Multiple installations record this revision. Select an exact catalog version instead."); }
    let entry = selected(label, raw_entry).ok_or("The installed Chromium record is invalid.")?;

    let root = home.join("installs");
    let canonical_root = fs::canonicalize(&root).map_err(|_| "The Chromium installs directory is missing or unreadable.")?;
    let outside = "The installed Chromium path is outside the chvm installs directory.";
    let stored = std::path::absolute(entry.path).map_err(|_| outside)?;
    let canonical_display = PathBuf::from(display_path(&canonical_root).ok_or(outside)?);
    if !within(&root, &stored) && !within(&canonical_display, &stored) { return Err(outside); }
    let dir = fs::canonicalize(stored).map_err(|_| "The installed Chromium directory is missing or unreadable.")?;
    if !within(&canonical_root, &dir) { return Err(outside); }
    let candidates: &[&str] = if mac { &["Contents/MacOS/Chromium"] } else { &["chrome.exe", "chrome-win/chrome.exe"] };
    let access_error = "The installed Chromium executable is not accessible.";
    for file in candidates {
        let path = match fs::canonicalize(dir.join(file)) {
            Ok(p) => p,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(_) => return Err(access_error),
        };
        let unsafe_path = "The installed Chromium executable path is unsafe.";
        let shown = display_path(&path).ok_or(unsafe_path)?;
        if !within(&dir, &path) || shown.contains(['\r', '\n']) { return Err(unsafe_path); }
        let meta = fs::metadata(&path).map_err(|_| access_error)?;
        if !meta.is_file() { return Err("The installed Chromium executable path is not a file."); }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o111 == 0 { return Err(access_error); }
        }
        return Ok(json!({"schemaVersion":1,"provider":"chromium-snapshot","versionLabel":label,
            "revision":entry.revision.0,"executablePath":shown}));
    }
    Err("The installed Chromium executable is missing.")
}

fn run() -> Result<(), &'static str> {
    let mac = cfg!(all(target_os = "macos", target_arch = "aarch64"))
        || cfg!(target_os = "linux") && env::var("CHVM_LOCATOR_SIMULATE_MAC").as_deref() == Ok("1");
    if !mac && !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        return Err("Managed Chromium snapshots support only macOS Apple Silicon and Windows x64.");
    }
    let args: Vec<_> = env::args().skip(1).collect();
    let [command, query, option] = args.as_slice() else { return Err("Prototype only supports which <selector> --json."); };
    if command != "which" || option != "--json" { return Err("Prototype only supports which <selector> --json."); }
    let home = env::var_os("CHVM_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("Prototype requires absolute CHVM_HOME.")?;
    use io::Write;
    writeln!(io::stdout().lock(), "{}", locate(query, &home, mac)?).map_err(|_| "Cannot write locator output.")
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => { eprintln!("Error: {e}"); ExitCode::FAILURE },
    }
}
