# chvm

**Launch the Chromium version your bug happens on.**

Testing a bug that only shows up in an older Chrome? Install and open that Chromium version without replacing your everyday browser.

### Terminal demo · 15 seconds

![Animated chvm demo: list Chromium versions, install Chromium 138, and open it](docs/assets/chvm-terminal-demo.webp)

[Open the full-resolution video](https://amirkabiri.github.io/chvm/terminal-demo.html). Recorded on Windows: `chvm ls`, `chvm install 138`, then `chvm open 138`.

## Open Chromium 70

**Apple Silicon Mac · native arm64 Node.js 20+ · Rosetta · Python 3.11+**

This Intel snapshot needs Rosetta, which [supports ordinary Intel apps through macOS 27, not macOS 28](https://support.apple.com/en-us/102527).

```sh
npm install -g chvm
preview_home=
new_home="$(mktemp -d)" && test -n "$new_home" &&
  CHVM_HOME="$new_home" chvm eap && preview_home="$new_home"
```

Run all three blocks in the same terminal. In `chvm eap`, use Space to enable **Historical Chromium on Apple Silicon**, then Enter to save. If setup fails or you cancel, stop before installing.

```sh
CHVM_HOME="${preview_home:?Run the preview setup first}" chvm install 70
```

Disconnect from the internet before opening the historical build. Use trusted local test pages only.

```sh
CHVM_HOME="${preview_home:?Run the preview setup first}" chvm open 70
```

Use `chvm ls` to find other versions. This example uses an early-access Chromium snapshot, not branded Google Chrome. See [supported versions by OS](https://github.com/amirkabiri/chvm/blob/main/docs/verified-browser-coverage.md) before choosing a build.

[Getting started and CI recipes](https://amirkabiri.github.io/chvm/) · [Try a CSS regression example](https://github.com/amirkabiri/chvm/blob/main/docs/compatibility-color-mix.md) · [Report a compatibility issue](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml)

## License

[MIT](LICENSE)

<details>
<summary>Bundled Undici license notice</summary>

```text
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>

<details>
<summary>Bundled jsonc-parser license notice</summary>

The MIT License (MIT)

Copyright (c) Microsoft

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

</details>

<details>
<summary>Bundled Sentry Node.js SDK license notice</summary>

```text
MIT License

Copyright (c) 2019 Functional Software, Inc. dba Sentry
Copyright (c) 2023-2025 Functional Software, Inc. dba Sentry
Copyright (c) 2025 Functional Software, Inc. dba Sentry

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>
