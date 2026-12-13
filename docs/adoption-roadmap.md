# chvm adoption roadmap

**Goal:** Make it easy to reproduce a frontend regression in the exact browser build where it occurs, then replay it on another machine or in CI. Focus on developers and test owners facing real browser-version differences, not every frontend developer. See the [user evidence](user-needs-and-growth.md), [GitHub examples](github-project-benchmark.md), and [competitor comparison](competitor-benchmark.md).

## Baseline and first test window

The first decision sprint runs December 6–12, 2026 (Tehran time). Review the results on December 13. The starting public counts were 40 stars, 6 forks, and 318 npm download requests for the seven days through December 4. These are not user counts. No independent successful runs of the current onboarding path have been confirmed.

**Primary target:** three independent projects or cases reproduce an exact-build result, and at least two return for a second run or voluntarily keep the pin in their project. Aim for five witnessed or independently reported attempts across CI users and constrained-browser developers if participation permits. These are decision targets, not promised user behavior. Report the numerator and denominator, with no conversion claim if too few volunteers participate. A chvm-maintained demo, automated npm downloads, and paid/hosted testing are not independent activations.

## Decision checkpoints

| When | Result to look for |
| --- | --- |
| Within 24 hours | First stock, two-build proof on the supported Ubuntu x64 host, or a named artifact/launcher failure and evidence. Track this in [#79](https://github.com/amirkabiri/chvm/issues/79). |
| By day 3 | Done: the [downloadable CI example](https://amirkabiri.github.io/chvm/#ci-quick-start) shows a browser compatibility difference using two exact Chrome for Testing builds. This is a maintainer-run demonstration. |
| Day 7 | Decide whether to ship the repeated workflow, repair one onboarding blocker, or defer coverage expansion. Use actual independent successes/repeats and count zero honestly. |

## Work in order

| Order | Deliverable | How to know it is done |
| --- | --- | --- |
| P0 · Reduce first-run friction | Put the supported desktop and CI hands-on paths next to the README result. Stop linking first-time users to a maintainer-only lab. Make the exact versions, supported hosts and preview limits easy to find. | A clean supported host runs the documented path and observes the documented version/result; record elapsed total and download time separately. Aim for 10 minutes from README to the first result. |
| P0 · Prove a reliable release | Done: [1.7.3](https://github.com/amirkabiri/chvm/releases/tag/v1.7.3) was the first real release under the exact archive gate. | [Release run](https://github.com/amirkabiri/chvm/actions/runs/47571152088) verified identical tested and npm registry bytes, then confirmed the GitHub release. |
| P1 · Prove two exact builds in CI | Done: [Playwright and Cypress both ran the public ZIP](https://github.com/amirkabiri/chvm/actions/runs/48180023317) on Ubuntu 22.04 x64. The same fixture showed the fallback in Chrome `156.0.8078.80` and the native result in `158.0.8127.107`. | Both runners observed the expected result on the first run and a replay with fresh profiles. Count this as CI proof, not independent adoption. |
| P1 · Measure real use | Observe the path from a clean checkout to a first independent run. Collect only opt-in, sanitized evidence through the [compatibility form](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml). Prepare one targeted public-tool listing only after the recipe is ready and external outreach is approved. | Count independent successful runs, repeats, and specific failures; record aggregate referrers or npm trends separately where available. Do not infer causality from stars or release spikes. |
| P2 · Make results portable | Try a path-free text result first: provider, exact revision/version, observed version, host tuple, runner, fixture ID, status. Productize a lock/report only if users actually need to replay or share it. | At least two independent cases used the result to reproduce or hand off a bug. Never add personal paths, profiles, private URLs, raw logs, or default telemetry. |
| P2 · Expand if the evidence warrants it | Prefer an official artifact and one platform/version request cluster. Keep Firefox lifecycle, Chrome breadth, and typed boundary work under the [engineering roadmap](roadmap.md). | Prioritize a target after repeated independent requests for the same gap, then require native, sandboxed launch evidence. Keep Safari/Edge detection, physical TVs and mobile WebViews distinct. |

## Review and stop rules

Check daily during the decision sprint: first-run attempts, time to first result, repeat runs, common failure, and maintenance cost. Link only public or explicitly permitted sanitized proof. Keep “listed,” “installed,” and “ran with this fixture” separate. If projects already succeed with setup-chrome or their test runner and do not need chvm, record that as a failed differentiation hypothesis.

At the day-seven review, if no independent run succeeded, fix onboarding or positioning before adding browser providers. If runs happen but don't repeat, compare the actual workflow with competitors and simplify or stop the narrow feature. If the results meet the activation/repeat targets, improve the most common blocker first. Defer a generalized installer Action, bundled drivers, hosted browser service, and broad historical Safari work until distinct demand warrants them.

### December 13 sprint review

The December 6–12 sprint verified two exact builds and a fresh-profile replay in the maintainer-run CI fixture. No independent attempts, first successes, repeats, or blockers were reported in the public issue reports and discussions checked. That measures reported evidence only, not user count or conversion.

Next: make the desktop result and the existing opt-in sharing link easier to find. Revisit direction when independent reports identify a repeated need; do not infer demand from the technical replay alone.
