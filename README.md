# chvm: Chromium Version Manager

Install exact browser builds side by side. Reproduce frontend bugs without replacing your everyday browser.

[![Same CSS, different results: Chromium 108 needs the fallback; Chromium 138 renders both swatches.](https://raw.githubusercontent.com/amirkabiri/chvm/main/docs/assets/color-mix-comparison.svg)](https://github.com/amirkabiri/chvm/blob/main/docs/compatibility-color-mix.md)

[Documentation and getting started](https://amirkabiri.github.io/chvm/)

## Try it

**Apple Silicon macOS or Windows x64 · Node.js 20+**

On a Mac, `node -p process.arch` should print `arm64`.

```sh
npx --yes chvm@1.16.1 update
npx --yes chvm@1.16.1 install 1465706
npx --yes chvm@1.16.1 which 1465706
```

**Ubuntu 22.04 x64?** [Compare Chrome 156 and 158 in Playwright or Cypress](https://amirkabiri.github.io/chvm/#ci-quick-start).

[Supported builds](https://github.com/amirkabiri/chvm/blob/main/docs/verified-browser-coverage.md) · [Commands, browsers, and proxies](https://github.com/amirkabiri/chvm/blob/main/docs/cli-guide.md) · [Report a compatibility issue](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml)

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
