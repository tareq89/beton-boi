// Budgets measured against a mid-range Android on 3G — the actual device
// profile of a school administrator in Dhaka. See #149 for the reasoning;
// raising any number here is a deliberate decision, same rule as the
// bundle ceiling in check-route-chunks.mjs.
//
// Tighten toward the targets in `assert` below as the numbers improve.
module.exports = {
  ci: {
    collect: {
      numberOfRuns: 3,
      puppeteerScript: './scripts/lighthouse-auth.cjs',
      url: [
        'http://localhost:5174/login',
        'http://localhost:5174/fees/dues',
        // The guardian portal landing, measured as parent@biddaloy.test (see
        // lighthouse-auth.cjs). It is here because it is the page a webfont
        // swap is most likely to shift — [8.13.2] added the two self-hosted
        // subsets, and this is where the 0.1 CLS budget has to prove it.
        'http://localhost:5174/portal',
        // No student-detail URL here: its id only exists once the database
        // is seeded, so CI resolves it at runtime. CI does not *append* to
        // this list either — `--collect.url` flags replace it wholesale, so
        // a URL added here is a no-op in CI unless it is also added to the
        // Lighthouse step in .github/workflows/ci.yml.
        //
        // /portal is last so the one guardian login happens once, at the
        // end; lighthouse-auth.cjs re-logs-in only when the required
        // identity changes.
      ],
      settings: {
        formFactor: 'mobile',
        screenEmulation: { mobile: true, width: 360, height: 640, deviceScaleFactor: 2 },
        // Explicit 3G, not Lighthouse's slow-4G default (1.6 Mbps / 150 ms).
        throttling: {
          rttMs: 400, // 3G RTT
          throughputKbps: 700, // 3G downlink
          cpuSlowdownMultiplier: 4,
        },
      },
    },
    assert: {
      assertions: {
        // TARGET: performance >= 0.8, LCP <= 4000 ms, TBT <= 600 ms. Not reachable yet: first load is
        // 664 KB of JavaScript (#4405). Measured on main, 2026-12: performance 0.31-0.75, LCP 14-22 s,
        // TBT up to 1557 ms. The gates below are that floor with headroom, so a regression still fails.
        'categories:performance': ['error', { minScore: 0.3 }],
        // 100, not 90: the Lighthouse a11y audit is a shallow check;
        // anything under perfect on a shallow check means something
        // obvious is broken.
        'categories:accessibility': ['error', { minScore: 1 }],
        'categories:best-practices': ['error', { minScore: 0.9 }],
        'largest-contentful-paint': ['error', { maxNumericValue: 25000 }],
        'cumulative-layout-shift': ['error', { maxNumericValue: 0.1 }],
        // INP is a field-only metric; TBT is its lab proxy.
        'total-blocking-time': ['error', { maxNumericValue: 2000 }],
      },
    },
    upload: { target: 'filesystem', outputDir: '.lighthouseci' },
  },
};
