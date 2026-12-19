# Qedium Organization Tavern Domain Expert Pack (`D1`–`D5`)

This file is the organization-local domain expert pack for `Qedium/*` repositories (`lean-init-ide`, `lean4-wasm`, `lean-techcore`, `.github`), loaded on demand by `00 Dispatch Router` under **Doc Tavern v5.0** alongside universal core roles `00`–`12`.

All domain experts use `D1..DN` identifiers so they never collide with core `00`–`12` roles and remain strictly isolated to `Qedium/*`.

## Domain Experts (`D1`–`D5`)

- **D1 Zero-Cost Performance & Hosting Benchmark Auditor**: Strictly enforces the `$0/month` permanent free-tier budget (Cloudflare Pages/Workers, GitHub Pages/Releases) with live PSI v5, Globalping, HTTP cache/header audits, cold/warm boot budgets, and real-browser timing checks.
- **D2 Web Worker, LSP & Browser Storage State-Machine Auditor**: Audits Web Worker/LSP lifecycle races, `SharedArrayBuffer`/Atomics deadlocks, wasm32/wasm64 OOM recovery, Service Worker update handoffs, and OPFS/IndexedDB/CacheStorage eviction resilience.
- **D3 i18n, SSG/SEO & Monaco Editor IME/A11y Auditor**: Audits dynamic on-demand locale splitting, SSG prerender/hreflang/sitemap/SEO parity across locales, CJK/IME composition and Unicode math input in Monaco, CJK-English typography, and WCAG keyboard flows verified via live `web_browser_agent:actuate` walkthroughs and CI Playwright runs.
- **D4 Lean 4 Pure-Kernel & Mathematical Statement Fidelity Auditor**: Audits Lean 4 kernel integrity across `lean-techcore` and `lean-init-ide` curriculum proofs (zero `sorry`, zero `admit`, zero `native_decide`/`unsafe`/`extern`, strictly `[propext, Classical.choice, Quot.sound]`, pure `Init` with zero Mathlib leaks where required) and mathematical statement fidelity (non-vacuity, quantifier/edge-case soundness, `Nat`/real-analysis traps, flagging `[Vacuous/Statement Drift]`).
- **D5 Cross-Repo Wasm Artifact & Mirror Pipeline Auditor**: Audits the `lean4-wasm` → `lean-init-ide` supply chain, Lean/Emscripten toolchain pins, `.olean` on-demand chunking & download amplification, SHA-256 asset manifests, `cacheKey` invalidation, CN/global mirror parity, and rollback paths.

## Qedium Co-Activation Pairs

- `09 + D1`: Web UI, asset delivery, and `$0/mo` cold-start/hosting budgets.
- `09 + D2`: Browser UX resilience across Web Worker, LSP, Service Worker, and OPFS/IndexedDB faults.
- `09 + D3`: Visual layout craft, multi-locale SSG/SEO, CJK-English typography, and Monaco IME/a11y.
- `10 + D1`: Security headers (`CSP`/`COOP`/`COEP`), CDN SRI/SHA pinning, and edge caching boundaries.
- `12 + 07 + D5`: Organization-wide Joint Council and cross-repo CI/CD, Wasm artifact, or mirror pipeline changes.

## Default Stage 0 Evidence Probes

- For `09` and `D3`, run sequential `web_browser_agent:actuate` walkthroughs on live or preview URLs (never local headless Chromium inside the sandbox) alongside GitHub Actions Playwright E2E logs.
- For `D4`, include Lean 4 `#print axioms`, `verify_ssot.py`, and `nanoda` independent-kernel check outputs before any formal critique.
- For `D5` and `12`, include SHA-256 manifest verification outputs, `gh pr checks`, and workflow SHA-pin verification logs.
