# Contributing to chvm

Keep changes focused. In your pull request, describe the behavior that changed, the checks you ran, and what you couldn't verify.

## Run the local checks

Use Node.js 22 from [`.node-version`](.node-version) and pnpm 10.14.0, as pinned in [CI](.github/workflows/cli-checks.yml). From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm exec tsc --noEmit --noUnusedLocals --noUnusedParameters
pnpm exec tsc -p tsconfig.test.json --noEmit
pnpm build
npm run test:pack
pnpm test --runInBand
```

Use the project's Prettier on the TypeScript files you touch (for example, `pnpm exec prettier --write src/path.ts`). Review the diff and leave unrelated formatting alone.

Add focused regression tests using synthetic fixtures. The local CLI and package checks do not establish that a real browser runs on a given host. For native verification, use a pinned browser, a disposable profile, and a trusted local fixture. Keep the browser sandbox and stock OS protections enabled; record a blocked or untested result instead of weakening protections. See the [tested browser coverage](docs/verified-browser-coverage.md) and [testing roadmap](docs/testing-roadmap.md).

## Choose the squash title deliberately

Check the [release rules](.releaserc.json) before merging. Use a `docs:` squash title for documentation-only changes. Ordinary `docs:` commits do not publish a new npm version on their own. README changes are visible on GitHub after merge and are included in the next eligible npm release. Documentation changes can appear in that release's notes. Breaking changes still follow the normal release rules.

## Report a browser issue

Use the [browser compatibility form](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml). Share the exact browser version or revision, host OS and architecture, failing stage, and a small synthetic reproduction. Issues are public: leave out raw logs, private paths, account details, proxy settings, tokens, and private URLs.
