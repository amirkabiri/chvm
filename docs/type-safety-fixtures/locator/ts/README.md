# Narrow TypeScript locator control

`main.ts` uses the checked-out Chromium-snapshot locator and registry reader.
It has no full CLI import, command framework, other providers or network calls.
The scope is exactly `which <selector> --json` with a temporary absolute
`CHVM_HOME`; this is a measurement control, not a shipped CLI.

From the repository root, with Node.js and esbuild 0.27.1:

```sh
root=docs/type-safety-fixtures/locator
npx --yes esbuild@0.27.1 "$root/ts/main.ts" --bundle --platform=node \
  --format=cjs --target=node20 --minify --outfile=./ts-locator.cjs
python3 "$root/baseline.py" ./ts-locator.cjs --simulate-mac
```

The Node adapter in `baseline.py` labels its result `packaged`, even when its
input is this locally built control. Omit `--simulate-mac` on a supported native
fixture host. Linux simulation selects the macOS code path but still uses the
Linux filesystem; it does not validate native macOS or Windows behavior.

For a head-to-head warm-start comparison on Linux x64, pass the control as a
fourth arm. The same Node executable and simulation preload launch both
the control and the full npm bundle.

```sh
python3 "$root/benchmark.py" /path/to/verified/npm/dist/cli.cjs \
  /path/to/go-locator /path/to/chvm_locator_probe --ts ./ts-locator.cjs
```

The benchmark includes process startup, registry/file resolution, and output;
it does not measure equivalent release artifacts, cold startup, Node SEA,
or real browser launch.
