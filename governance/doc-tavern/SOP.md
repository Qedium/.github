# Doc Tavern v4 Standard Operating Procedure (SOP)

This SOP governs adversarial documentation, governance, engineering entropy, browser UX/resilience, $0/month hosting performance, and security boundary reviews across the Qedium organization (`lean-init-ide`, `lean4-wasm`, `lean-techcore`, and `.github`). All public review archives live in `Qedium/lean-init-ide` under **[Doc Tavern（文档酒馆）](https://github.com/Qedium/lean-init-ide/discussions/categories/doc-tavern-文档酒馆)**.

## 1. Execution Modes

1. **Dynamic Routing Mode (Default)**: The **Dispatch Router** (`personas/00_dispatch_router.md`) inspects target type, changed file surfaces, and Diátaxis quadrant, activates whichever critics concrete risk warrants from the 13-critic org pool and [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md) (**no hardcoded headcount floor or cap**—a narrow change may activate 1 critic, while a multi-surface change may activate more; every activated critic must correspond to a concrete risk), enforces co-activation pairs (`08`+`18`, `09`+`10`, `09`+`17`, and `10`+`11` where applicable), and dispatches required **Evidence Pre-flight Probes**. Mandatory anchors (`00`, `07`, `01`) are never benched.
2. **Per-Repo Domain Plugin Roundtable**: For focused single-repository reviews, mount the repository's domain-specific plugin critic(s) from [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md) on top of the org anchors (`00` Dispatch Router + `07` Fact-Checker + `01` Tavern Keeper), pairing with relevant org critics (`09`, `10`, `11`, `03`) whenever cross-surface risk applies.
3. **Full-House Mode (Owner-Triggered Only)**: Activated **only** when the repository owner explicitly calls `"全量模式"` / `"Full-House Mode"`. Activates **all 13 org critics** in parallel (all 16 org roles plus applicable repo domain plugins).

## 2. Public Read-Only Thread Setup (Two-Layer Lock)

1. **Category lock**: `Doc Tavern（文档酒馆）` uses GitHub's **Announcement** format, so only Maintainers and Admins can open new threads.
2. **Thread lock**: Immediately after posting Floor 0, lock the Discussion thread. External visitors retain full read-only visibility into the review rationale, empirical probe data, and boundary ledger, while Write/Maintain/Admin accounts continue posting structured debate floors without external interruption.

## 3. Four-Phase Debate Protocol

Each review opens one dedicated thread titled `[Doc Tavern] <repo>/<target> (<short-sha>)`. Every floor starts with a standardized role header (for example, `### [Zero-Cost Perf · Blind Critique]`).

### Floor 0 — Dispatch Manifest, Pre-flight Probes & Opening Brief (`00` + `01`)

- **Execution Mode**: `Dynamic Routing` (default), `Per-Repo Domain Plugin`, or `Full-House (Owner-Triggered)`.
- **Activation Manifest**: exact list of activated critics (risk-driven with no hardcoded cap in Dynamic Routing; repo plugins + paired org critics in Domain Plugin mode; all 13 org critics + applicable plugins in Full-House) and skipped critics with one-line rationale.
- **Pre-flight Probe Summary ("No Data, No Mic")**: executed probe outputs required by `08–11`, `17–20`, and active domain plugins (PSI JSON, Globalping latency, `curl -I` headers, Playwright screenshots/fault logs, `knip`/bundle stats, `pnpm audit`, `lake build` / `#print axioms`, manifest SHA-256 checks). Critics `08–11`, `17–20`, and domain plugins may not enter Phase 1 without completed probe data.
- Target repository, exact file path(s) or deployed URL, baseline commit SHA, and assigned Diátaxis quadrant / surface.
- Lock the thread immediately after posting Floor 0.

### Phase 1: Blind Critique (Strict 1-Persona-Per-Context Isolation)

Run **only the activated critics** in parallel, each in its own **strictly isolated context / dedicated subagent** (**1 persona = 1 subagent**, never bundling multiple critics into one context or role-switching in a single conversation) without letting them see each other's drafts:

- Eligible org pool: `02` Novice, `03` Lean/Mathlib Veteran, `04` Wasm Integrator, `05` HN Red Team, `06` Meta-Governance, `08` Engineering Entropy & Deps, `09` Browser UX & Resilience, `10` Zero-Cost Perf & Hosting, `11` Security & Supply-Chain, `17` Worker/LSP/Storage State-Machine, `18` Code Architecture & Tech-Debt, `19` i18n/SSG/Editor IME/A11y, `20` Cross-Repo Artifact & Mirror Pipeline.
- Eligible repo plugins: see [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md).

**Zero-quota evidence-grounded reporting rules**:

- Opening compliments or polite hedging are forbidden.
- Report every real defect found, citing exact file/line references, repro steps, or measured probe numbers.
- **Zero defect-count quota**: never fabricate filler issues to hit an arbitrary number. If no genuine defect exists within a critic's scope, return `LGTM` together with the exact files, commands, or probe artifacts inspected.

### Phase 2: Evidence Tagging (`07` Fact-Checker)

The Fact-Checker (`personas/07_fact_checker.md`) verifies every disputed claim against live repository files, manifests, executed test/CLI outputs, probe JSON/screenshots, and GitHub Issue/Discussion state, assigning exactly one tag:

- `[Verified Fact]` | `[Unshipped Promise]` | `[Doc Drift]` | `[Overclaim]` | `[CI/Test/Code Bloat]` | `[UX/Resilience Defect]` | `[Perf Bottleneck]` | `[Security Gap]` | `[Concurrency/Storage Race]` | `[Architecture/Coupling Debt]` | `[i18n/SSG/A11y Gap]` | `[Pipeline/Pin Drift]`

### Phase 3: Roundtable Verdict & Boundary Ledger (`01` Tavern Keeper)

If a cross-domain root cause surfaces, the Tavern Keeper may summon an additional specialist critic before finalizing. Then synthesize into three required outputs:

1. **Diff-ready directives**: explicit `Keep` / `Simplify` / `Relocate` / `Merge` / `Delete` / `Fix` instructions.
2. **Proven Current Boundary vs. Planned Roadmap Ledger**: two-column ledger separating verified shipped capabilities from unshipped roadmap items.
3. **Follow-up Issues / PRs**: concrete governance, entropy, UX, $0 performance, or security tasks classified into `human:architecture` vs. `agent:ready`.

### Phase 4: Grounded Execution & Binary Release Gate (Final Sign-Off)

1. Apply the changes in a PR (preserving bilingual parity required by `pnpm run verify:docs`).
2. Run deterministic local gates (`pnpm run format:check`, `pnpm run verify:docs`, and affected tests).
3. Verify the **binary Pass / Fail release gate** in [RUBRIC.md](RUBRIC.md): zero Fact-Checker vetoes, all verified blockers fixed or tracked in public Issues, and bilingual factual parity.
4. Post the final Sign-Off floor with the PR link, tracking Issue links, and binary `PASS` / `FAIL` gate verdict with Fact-Checker sign-off. Keep the thread locked as a permanent audit record and link it discreetly from the updated document when applicable.
