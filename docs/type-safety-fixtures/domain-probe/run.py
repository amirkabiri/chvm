"""Run the same domain type misuse probes with local toolchains (no downloads)."""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENV = dict(os.environ, GOTOOLCHAIN="local", GOPROXY="off", GOSUMDB="off")
TSC, GO, RUSTC = [os.environ.get(name.upper(), name) for name in ("tsc", "go", "rustc")]

TESTS = {
    "valid_locate": [
        """if (locate(Revision.parse('1465706'), Managed.snapshot()) !== 'snapshot:1465706') throw Error('bad locate');
if (CatalogLabel.parse('138.0.7204.185').label() !== '138.0.7204.185') throw Error('bad label');""",
        """r, err := d.ParseRevision("1465706")
if err != nil { panic(err) }
if s, err := d.Locate(r, d.Snapshot()); err != nil || s != "snapshot:1465706" { panic("bad locate") }
if _, err := d.ParseCatalogLabel("138.0.7204.185"); err != nil { panic(err) }""",
        """assert_eq!(d::locate(d::Revision::parse("1465706").unwrap(), d::Managed::snapshot()), "snapshot:1465706");
assert_eq!(d::CatalogLabel::parse("138.0.7204.185").unwrap().label(), "138.0.7204.185");""",
        ("", "", ""),
    ],
    "label_as_revision": [
        "locate(CatalogLabel.parse('138.0.7204.185'), Managed.snapshot());",
        'label, _ := d.ParseCatalogLabel("138.0.7204.185"); d.Locate(label, d.Snapshot())',
        'd::locate(d::CatalogLabel::parse("138.0.7204.185").unwrap(), d::Managed::snapshot());',
        ("TS2345", "cannot use label", "E0308"),
    ],
    "raw_as_revision": [
        "const raw: unknown = '1465706'; locate(raw, Managed.snapshot());",
        'var raw any = "1465706"; d.Locate(raw, d.Snapshot())',
        'let raw = "1465706"; d::locate(raw, d::Managed::snapshot());',
        ("TS2345", "cannot use raw", "E0308"),
    ],
    "observed_as_managed": [
        "locate(Revision.parse('1465706'), new Observed('system'));",
        'r, _ := d.ParseRevision("1465706"); d.Locate(r, d.Observed{})',
        'd::locate(d::Revision::parse("1465706").unwrap(), d::Observed);',
        ("TS2345", "cannot use d.Observed", "E0308"),
    ],
    "construct_with_raw_field": [
        "new Revision('1465706');",
        '_ = d.Revision{value: "1465706"}',
        'd::Revision("1465706".to_owned());',
        ("TS2673", "unexported field value", "E0603"),
    ],
    "unhandled_new_provider": [
        "describe({ kind: 'future' });",
        'if d.Describe(d.FutureProvider) != "unhandled" { panic("probe did not exercise missing arm") }',
        "d::describe(d::Provider::Future);",
        ("TS2345", "", "E0004"),
    ],
    "zero_or_default_domain_value": [
        "locate(undefined, Managed.snapshot());",
        'if _, err := d.Locate(d.Revision{}, d.Snapshot()); err == nil { panic("accepted zero revision") }; r, _ := d.ParseRevision("1465706"); if _, err := d.Locate(r, d.Managed{}); err == nil { panic("accepted zero capability") }',
        'd::locate(d::Revision::default(), d::Managed::snapshot());',
        ("TS2345", "", "E0599"),
    ],
}


def run(command, cwd, expected=""):
    p = subprocess.run(command, cwd=cwd, env=ENV, text=True, capture_output=True)
    diagnostic = p.stdout + p.stderr
    if expected:
        assert p.returncode and expected in diagnostic, (command, expected, diagnostic)
        return "compiler rejected"
    assert p.returncode == 0, (command, diagnostic)
    return "passed"


def probe(work, name, case):
    tcode, gcode, rcode, expected = case
    t, g, r = [work / folder for folder in ("ts", "go", "rust")]
    if name == "unhandled_new_provider":
        for file, old, new in (
            (t / "domain.ts", "| { kind: 'system' };", "| { kind: 'system' } | { kind: 'future' };"),
            (g / "domain/domain.go", "    SystemProvider\n", "    SystemProvider\n    FutureProvider\n"),
            (r / "domain.rs", "Snapshot, System }", "Snapshot, System, Future }"),
        ):
            body = file.read_text()
            assert old in body
            file.write_text(body.replace(old, new))
    for path, content in (
        (t / "use.ts", "import {Revision,CatalogLabel,Managed,Observed,locate,describe} from './domain';\n" + tcode),
        (g / "main.go", 'package main\nimport d "example.test/chvm-domain/domain"\nfunc main() {\n' + gcode + '\n}'),
        (r / "main.rs", "mod domain; use domain as d;\nfn main() {\n" + rcode + "\n}"),
    ):
        path.write_text(content)
    results = {}
    for name_, path, command, entry, match in (
        ("TypeScript", t, [TSC, "--strict", "--skipLibCheck", "--target", "ES2022", "--module", "commonjs", "use.ts"], ["node", "use.js"], expected[0]),
        ("Go", g, [GO, "build", "-buildvcs=false", "-o", "probe", "."], [str(g / "probe")], expected[1]),
        ("Rust", r, [RUSTC, "--edition=2024", "main.rs", "-o", "probe"], [str(r / "probe")], expected[2]),
    ):
        results[name_] = run(command, path, match)
        if not match:
            run(entry, path)
            if name != "valid_locate":
                results[name_] = "runtime probe caught" if name == "unhandled_new_provider" else "runtime guard rejected"
    return results


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="chvm-domain-") as tmp:
        ENV["GOCACHE"] = os.environ.get("GOCACHE") or str(Path(tmp) / "go-cache")
        for key, case in TESTS.items():
            work = Path(tmp) / key
            for folder in ("ts", "go", "rust"):
                shutil.copytree(ROOT / folder, work / folder)
            print(json.dumps({"case": key, **probe(work, key, case)}), flush=True)
