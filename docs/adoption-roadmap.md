# chvm adoption roadmap

**Goal:** Make it easy to reproduce a frontend regression in the exact browser build where it occurs, then replay it on another machine or in CI. Focus on developers and test owners facing real browser-version differences, not every frontend developer. See the [user evidence](user-needs-and-growth.md), [GitHub examples](github-project-benchmark.md), and [competitor comparison](competitor-benchmark.md).

## Baseline and first test window

The first measurement window is December 6, 2026 through January 2, 2027 (UTC). The starting public counts were 40 stars, 6 forks, and 318 npm download requests for the seven days through December 4. These are not user counts. No independent successful runs of the current onboarding path have been confirmed.

**Primary target:** three independent projects or cases reproduce an exact-build result, and at least two return for a second run or voluntarily keep the pin in their project. Run at least five witnessed or independently reported problem/attempt observations across CI users and constrained-browser developers where participation permits. Report the numerator and denominator, with no conversion claim if too few volunteers participate. A chvm-maintained demo, automated npm downloads, and paid/hosted testing are not independent activations.

## Work in order

| Order | Deliverable | How to know it is done |
| --- | --- | --- |
| P0 · Reduce first-run friction | Put the supported desktop and CI hands-on paths next to the README result. Stop linking first-time users to a maintainer-only lab. Make the exact versions, supported hosts and preview limits easy to find. | A clean supported host runs the documented path and observes the documented version/result; record elapsed total and download time separately. Aim for 10 minutes from README to the first result. |
| P0 · Prove a reliable release | Validate the first real npm release under the verified archive gate in [#76](https://github.com/amirkabiri/chvm/pull/76). | Linux, macOS and Windows install the same candidate; tested, npm and released artifact evidence agrees; no rerun or duplicate publish to paper over delayed indexing. |
| P1 · Prove two exact builds in CI | Select a second official Chrome for Testing build for the current Ubuntu x64 runner path. Before adding catalog breadth, test the exact download and stock sandbox, then demonstrate one checked-in expected failing/passing assertion across both builds with runner/version evidence. | Browser version is independently reported by the running executable and both outcomes are repeatable in a fresh checkout. If the candidate or runner is incompatible, record the reason and do not advertise it. |
| P1 · Measure real use | Observe the path from a clean checkout to a first independent run. Collect only opt-in, sanitized evidence through the [compatibility form](https://github.com/amirkabiri/chvm/issues/new?template=browser-compatibility.yml). Prepare one targeted public-tool listing only after the recipe is ready and external outreach is approved. | Count independent successful runs, repeats, and specific failures; record aggregate referrers or npm trends separately where available. Do not infer causality from stars or release spikes. |
| P2 · Make results portable | Try a path-free text result first: provider, exact revision/version, observed version, host tuple, runner, fixture ID, status. Productize a lock/report only if users actually need to replay or share it. | At least two independent cases used the result to reproduce or hand off a bug. Never add personal paths, profiles, private URLs, raw logs, or default telemetry. |
| P2 · Expand if the evidence warrants it | Prefer an official artifact and one platform/version request cluster. Keep Firefox lifecycle, Chrome breadth, and typed boundary work under the [engineering roadmap](roadmap.md). | Prioritize a target after repeated independent requests for the same gap, then require native, sandboxed launch evidence. Keep Safari/Edge detection, physical TVs and mobile WebViews distinct. |

## Review and stop rules

Review weekly: first-run attempts, time to first result, repeat runs, common failure, and maintenance cost. Link only public or explicitly permitted sanitized proof. Keep “listed,” “installed,” and “ran with this fixture” separate. If projects already succeed with setup-chrome or their test runner and do not need chvm, record that as a failed differentiation hypothesis.

At the four-week review, if no independent run succeeded, fix onboarding or positioning before adding browser providers. If runs happen but don't repeat, compare the actual workflow with competitors and simplify or stop the narrow feature. If the results meet the activation/repeat targets, improve the most common blocker first. Defer a generalized installer Action, bundled drivers, hosted browser service, and broad historical Safari work until distinct demand warrants them.
