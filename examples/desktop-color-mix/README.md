# Compare CSS color-mix on desktop Chromium

Use Node.js 22 on Apple Silicon macOS (arm64 Node) or Windows x64. Extract the
ZIP, open a terminal in the extracted `chvm-desktop-example` folder, and run:

```sh
npm ci --ignore-scripts
npm run compare
```

No source checkout or global chvm install is needed. Allow time and temporary
disk space for two browser downloads. The script pins chvm 1.8.7, installs the
exact snapshots in disposable state, and runs a generated loopback page with
fresh profiles and stock browser protections. It does not change your default
browser. Use old builds only for controlled compatibility tests, not browsing.

The two JSON lines report the versions and observed colors without local paths:

- Revision `1048383` reports Chromium `108.0.5306.0`. The unsupported
  declaration leaves the modern swatch unstyled and preserves the literal fallback.
- Revision `1465706` reports Chromium `138.0.7204.0`. The computed mix wins over
  the literal fallback.

These results concern this desktop fixture, not Smart TV support. A missing
catalog mapping or failed check stops the comparison rather than substituting a
different browser. A snapshot check failure names the exact revision and step
when available, without printing the browser’s or installer’s raw output.
