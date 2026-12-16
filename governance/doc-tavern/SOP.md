# Doc Tavern v3 Standard Operating Procedure (SOP)

This SOP governs adversarial documentation, governance, engineering entropy, browser UX/resilience, $0/month hosting performance, and security boundary reviews across the Qedium organization (`lean-init-ide`, `lean4-wasm`, `lean-techcore`, and `.github`). All public review archives live in `Qedium/lean-init-ide` under **[Doc Tavern（文档酒馆）](https://github.com/Qedium/lean-init-ide/discussions/categories/doc-tavern-文档酒馆)**.

## 1. Execution Modes

1. **Dynamic Routing Mode (Default)**: The **Dispatch Router** (`personas/00_dispatch_router.md`) inspects target type, changed file surfaces, and Diátaxis quadrant, activates **2–4 relevant critics** from the 9-critic pool (enforcing co-activation pairs `09`+`10` and `10`+`11` where applicable), and dispatches required **Evidence Pre-flight Probes**.
2. **Per-Repo Mini-Roundtable Mode (Plugin Registry)**: For focused single-repository reviews, mount **1–2 domain-specific critics** from [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md) on top of the org base (`00` Dispatch Router + `07` Fact-Checker) for a 3–4 person roundtable, optionally pairing with org critics (`09`, `10`, `11`) and escalating via the Tavern Keeper's 1-slot hook when cross-domain defects appear.
3. **Full-House Mode (Owner-Triggered Only)**: Activated **only** when the repository owner explicitly calls `"全量模式"` / `"Full-House Mode"`. Activates **all 9 critics** in parallel (all 12 roles).

## 2. Public Read-Only Thread Setup (Two-Layer Lock)

1. **Category lock**: `Doc Tavern（文档酒馆）` uses GitHub's **Announcement** format, so only Maintainers and Admins can open new threads.
2. **Thread lock**: Immediately after posting Floor 0, lock the Discussion thread. External visitors retain full read-only visibility into the review rationale, empirical probe data, and boundary ledger, while Write/Maintain/Admin accounts continue posting structured debate floors without external interruption.

## 3. Four-Phase Debate Protocol

Each review opens one dedicated thread titled `[Doc Tavern] <repo>/<target> (<short-sha>)`. Every floor starts with a standardized role header (for example, `### [Zero-Cost Perf · Blind Critique]`).

### Floor 0 — Dispatch Manifest, Pre-flight Probes & Opening Brief (`00` + `01`)

- **Execution Mode**: `Dynamic Routing` (default), `Per-Repo Mini-Roundtable`, or `Full-House (Owner-Triggered)`.
- **Activation Manifest**: exact list of activated critics (2–4 in Dynamic Routing; 1–2 repo plugins + optional paired org critic in Mini-Roundtable; all 9 in Full-House) and skipped critics with one-line rationale.
- **Pre-flight Probe Summary ("No Data, No Mic")**: executed probe outputs required by `08–11` and active domain plugins (PSI JSON, Globalping latency, `curl -I` headers, Playwright screenshots/fault logs, `knip`/bundle stats, `pnpm audit`, `lake build` / `#print axioms`, manifest SHA-256 checks). Critics `08–11` and domain plugins may not enter Phase 1 without completed probe data.
- Target repository, exact file path(s) or deployed URL, baseline commit SHA, and assigned Diátaxis quadrant / surface.
- Lock the thread immediately after posting Floor 0.

### Phase 1: Blind Critique (Activated Critics Only)

Run **only the activated critics** in parallel without letting them see each other's drafts (2–4 floors in Dynamic Routing Mode; 1–2 plugin floors + paired critics in Mini-Roundtable Mode; 9 floors in Full-House Mode):

- Eligible org pool: `02` Novice, `03` Lean/Mathlib Veteran, `04` Wasm Integrator, `05` HN Red Team, `06` Meta-Governance, `08` Engineering Entropy & Deps, `09` Browser UX & Resilience, `10` Zero-Cost Perf & Hosting, `11` Security & Supply-Chain.
- Eligible repo plugins: see [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md).

**Anti-sycophancy rules**:

- Opening compliments or polite hedging are forbidden.
- Every activated critic must submit **at least 3 concrete defects** citing exact file/line references, repro steps, or measured probe numbers.

### Phase 2: Evidence Tagging (`07` Fact-Checker)

The Fact-Checker (`personas/07_fact_checker.md`) verifies every disputed claim against live repository files, manifests, executed test/CLI outputs, probe JSON/screenshots, and GitHub Issue/Discussion state, assigning exactly one tag:

- `[Verified Fact]` | `[Unshipped Promise]` | `[Doc Drift]` | `[Overclaim]` | `[CI/Test/Code Bloat]` | `[UX/Resilience Defect]` | `[Perf Bottleneck]` | `[Security Gap]`

### Phase 3: Roundtable Verdict & Boundary Ledger (`01` Tavern Keeper)

If a cross-domain root cause surfaces, the Tavern Keeper may exercise the **1-Slot Escalation Hook** to summon **at most 1** extra critic before finalizing. Then synthesize into three required deliverables:

1. **Diff-ready directives**: explicit `Keep` / `Simplify` / `Relocate` / `Merge` / `Delete` / `Fix` instructions.
2. **Proven Current Boundary vs. Planned Roadmap Ledger**: two-column ledger separating verified shipped capabilities from unshipped roadmap items.
3. **Follow-up Issues / PRs**: concrete governance, entropy, UX, $0 performance, or security tasks.

### Phase 4: Grounded Rewrite & Rubric Gate (Final Sign-Off)

1. Apply the changes in a PR (preserving bilingual parity required by `pnpm run verify:docs`).
2. Run deterministic local gates (`pnpm run format:check`, `pnpm run verify:docs`, and affected tests).
3. Re-score against [RUBRIC.md](RUBRIC.md).
4. Post the final Sign-Off floor with the PR link, dimension scores for every activated persona, and Fact-Checker sign-off. Keep the thread locked as a permanent audit record and link it discreetly from the updated document when applicable.
