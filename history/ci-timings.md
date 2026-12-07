## CI timing trend

Over the trailing 54 run(s) (of 60 fetched, cancelled excluded from the failure rate below).

**Failure rate:** 96% (52/54)

### Wall time

| n | Median | p90 | Pass rate |
|---:|---:|---:|---:|
| 54 | 1121.0s | 1498.0s | 4% |

### Per-job

| Job | n | Median | p90 |
|---|---:|---:|---:|
| E2E cockpit | 54 | 1069.0s | 1130.0s |
| E2E smoke (chromium 4/4) | 46 | 865.0s | 1011.0s |
| E2E smoke (chromium 2/4) | 46 | 713.0s | 860.0s |
| E2E smoke (chromium 3/4) | 46 | 739.0s | 833.0s |
| Server e2e (1/2) | 40 | 634.0s | 745.0s |
| Server e2e (2/2) | 40 | 587.0s | 726.0s |
| E2E smoke (chromium 1/4) | 46 | 510.0s | 659.0s |
| Integration tests (1/3) | 40 | 497.0s | 616.0s |
| Demo-seed specs | 54 | 454.0s | 611.0s |
| Integration tests (2/3) | 40 | 467.0s | 572.0s |
| Integration tests (3/3) | 40 | 452.0s | 564.0s |
| Frontend tests (5/6) | 46 | 369.0s | 522.0s |
| Frontend tests (3/6) | 46 | 363.0s | 514.0s |
| Frontend tests (1/6) | 46 | 375.0s | 501.0s |
| Frontend tests (6/6) | 46 | 407.0s | 479.0s |
| Frontend tests (4/6) | 46 | 371.0s | 474.0s |
| Frontend tests (2/6) | 46 | 369.0s | 468.0s |
| Build, lint, unit tests | 54 | 150.0s | 438.0s |
| E2E PWA | 54 | 333.0s | 399.0s |
| Dependency vulnerability scan | 54 | 202.0s | 289.0s |
| Infra config tests | 54 | 226.0s | 285.0s |
| Landing build | 54 | 87.0s | 151.0s |
| User guide checks | 54 | 58.0s | 136.0s |
| Site build and test | 54 | 63.0s | 125.0s |
| Storybook build | 54 | 85.0s | 110.0s |
| Frontend coverage merge | 54 | 52.0s | 80.0s |
| Bundle size delta | 54 | 0.0s | 60.0s |
| Test timings & budgets | 54 | 21.0s | 28.0s |
| Detect changed areas | 54 | 13.0s | 16.0s |
| Integration tests (${{ matrix.shard }}/3) | 14 | -1.0s | 0.0s |
| Nightly quality (merge queue) | 54 | 0.0s | 0.0s |
| Server e2e (${{ matrix.shard }}/2) | 14 | -1.0s | 0.0s |
| Route sweeps (chromium-sweeps) | 54 | 0.0s | 0.0s |
| E2E smoke (${{ matrix.browser }} ${{ matrix.shard }}/4) | 8 | 0.0s | 0.0s |
| Frontend tests (${{ matrix.shard }}/6) | 8 | -1.0s | 0.0s |
