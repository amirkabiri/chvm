# chvm

**Launch the Chromium version your bug happens on.**

Testing a bug that only shows up in an older Chrome? Install and open that Chromium version without replacing your everyday browser.

[![15-second demo: chvm opens Chromium 138 on Windows and renders a local CSS test.](https://raw.githubusercontent.com/amirkabiri/chvm/main/docs/assets/chvm-launch-chromium-138-poster.png)](https://amirkabiri.github.io/chvm/assets/chvm-launch-chromium-138-15s.mp4)

[Watch the 15-second video (MP4)](https://amirkabiri.github.io/chvm/assets/chvm-launch-chromium-138-15s.mp4) · Edited from a real Windows launch.

## Open Chromium 70

**Apple Silicon Mac · native arm64 Node.js 20+ · Rosetta · Python 3.11+**

```sh
npm install -g chvm
chvm eap
```

Use Space to enable **Historical Chromium on Apple Silicon**, then Enter to save.

```sh
chvm install 70
```

Disconnect from the internet before opening the historical build. Use trusted local test pages only.

```sh
chvm open 70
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
