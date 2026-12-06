# Linux x64 CI runner successor

**Decision:** Keep the verified Chrome for Testing reproduction on GitHub-hosted Ubuntu 22.04 x64 for now. No successor is verified or configured. GitHub [plans its first brownout for March 23, 2027 and retirement for April 17, 2027](https://github.com/actions/runner-images/issues/14254). Target a decision before the first brownout. [Linux ARM64](https://github.com/amirkabiri/chvm/issues/63) is a separate track.

| Stock GitHub runner | Observed with chvm-managed Chrome for Testing |
| --- | --- |
| [Ubuntu 22.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47573367436) | Both exact builds, `156.0.8078.80` and `158.0.8127.107`, rendered a loopback fixture in Playwright and Cypress with the target browser sandbox active. |
| [Ubuntu 24.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47532447151/job/145712425682) | `158.0.8127.107` installed and was located, but neither runner rendered. The same build passed on the [22.04 control](https://github.com/amirkabiri/chvm/actions/runs/47532447151/job/145712426006). Chrome 156 was not tested on 24.04. |
| [Ubuntu 26.04 x64](https://github.com/amirkabiri/chvm/actions/runs/47586926907/job/145884020172) | Both builds installed and were located. Playwright could not launch either with stock protections, and Cypress was not tested. |

See [verified browser coverage](verified-browser-coverage.md) for the exact scope of those results.

## One candidate: CircleCI Cloud

CircleCI publishes a [standalone Ubuntu 24.04 amd64 machine image](https://circleci.com/developer/machine/image/ubuntu-2404) with dated tag `ubuntu-2404:2026.11.1`. Use the stock Gen1 Linux VM `medium` when evaluating that exact tag: CircleCI [does not offer dated tags on Gen2](https://discuss.circleci.com/t/android-and-linux-current-release-nov-2026/54988). CircleCI [lists medium Linux VMs on its Free plan](https://circleci.com/pricing/) and [documents up to 400,000 monthly credits for eligible public Linux open-source builds](https://circleci.com/docs/guides/plans-pricing/credits/#open-source-credit-usage). These are published terms, not a guarantee of this project's eligibility or future capacity.

This is a different provider image, not evidence that the browser will run. [Cypress documents Ubuntu 24.04 sandbox startup failures](https://docs.cypress.io/app/references/troubleshooting). The candidate is not connected to chvm; enabling a new CI integration requires separate authorization. This review identified no second distinct stock candidate.

## Acceptance

1. Record the exact image, OS, kernel, x64 architecture, non-root user and chvm version. Use the packed CLI to install and locate the two exact builds in a disposable home.
2. Run the [existing loopback fixture](../scripts/managed-cft-lab/) twice per build with pinned Playwright `1.65.0` and Cypress `16.5.0`. Require actual rendering, expected fixture results and active target Chrome sandbox evidence on both passes. Cypress's Electron harness is not evidence about the target browser.
3. Use fresh profiles, no release credentials, and unchanged host and browser protections. If anything fails, record the failing stage and leave that combination unverified. Do not count an install, a locator result or a supplied system Chrome binary as a pass.
