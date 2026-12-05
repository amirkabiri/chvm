# Run an existing Jellyfin webOS browser smoke with chvm

If a test already accepts a browser executable, chvm can pin that browser without changing the test. We verified this with the desktop browser smoke from the public [`skarm/jellyfin-webos` fork](https://github.com/skarm/jellyfin-webos/tree/dd3d88d9273d03a486a05c2b7558b8cede6214f9), not the LG Content Store app.

| Input | Verified in this experiment |
| --- | --- |
| chvm | Published npm package `1.7.1` |
| Provider and executable | Chrome for Testing, live `158.0.8127.107`, x64 |
| Test host | Ubuntu 22.04 x64, Node.js `22.22.0`, nonroot |
| External fixture | Commit `dd3d88d9273d03a486a05c2b7558b8cede6214f9`; unchanged smoke script, fixture, frontend files and version manifest |

## How the test picked the browser

The smoke already accepts `JELLYFIN_WEBOS_CHROME`. The only connection between the projects was the executable path:

```bash
npx --yes chvm@1.7.1 install 158.0.8127.107 --provider chrome-for-testing
JELLYFIN_WEBOS_CHROME="$(npx --yes chvm@1.7.1 which 158.0.8127.107 --provider chrome-for-testing)"
export JELLYFIN_WEBOS_CHROME
```

The path stays quoted, including when the browser home contains spaces. For the full setup, see the [exact verification workflow](https://github.com/amirkabiri/chvm/blob/6ec8541b7347f7bd4f13b7a025023fdac0dae8d1/.github/workflows/research-jellyfin-webos.yml). After installation, it ran `node tests/browser-smoke.js` from the pinned external fixture on a loopback-only network with a temporary home and browser profile. No TV SDK, upstream npm install, Docker or live media server was needed.

The [recorded CI run](https://github.com/amirkabiri/chvm/actions/runs/47550100734/job/145767586224) verified the running browser and its active sandbox. The unchanged test passed its focus and discovery checks, ten reloads, five reconnects, and two deliberate reload timeouts.

This was a chvm-maintainer test of an externally maintained fixture, not independent adoption or endorsement. It does not verify a TV device, packaged webOS privileges, playback, Chromium 108, or any other host/browser combination. For the historical Chromium comparison, see the [separate CSS fixture](compatibility-color-mix.md).
