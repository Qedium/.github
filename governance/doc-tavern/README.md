# Qedium Doc Tavern (v4) — Organization-Wide Adversarial Governance & Empirical Audit Suite

**Canonical org-level master suite**: This directory (`Qedium/.github/governance/doc-tavern/`) is the single canonical source of truth for **Doc Tavern v4** across all four Qedium repositories ([`Qedium/lean-init-ide`](https://github.com/Qedium/lean-init-ide), [`Qedium/lean4-wasm`](https://github.com/Qedium/lean4-wasm), [`Qedium/lean-techcore`](https://github.com/Qedium/lean-techcore), and [`Qedium/.github`](https://github.com/Qedium/.github)).

**Read this when**: auditing Qedium documentation (`README.md`, `README.zh-CN.md`, guides, specs), cross-repo governance alignment, CI/CD & test/code entropy, real-browser UX & resilience, $0/month hosting performance, web/Actions security boundaries, or running a per-repo domain-plugin roundtable via [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md).

**Single source of truth**: runtime manifests live in [lean4-runtime.json](https://github.com/Qedium/lean-init-ide/blob/main/config/lean4-runtime.json) and [lean4-wasm64-runtime.json](https://github.com/Qedium/lean-init-ide/blob/main/config/lean4-wasm64-runtime.json); compiler builds live in [Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm); kernel-pure Lean libraries live in [Qedium/lean-techcore](https://github.com/Qedium/lean-techcore); public review archives live in [Doc Tavern（文档酒馆）](https://github.com/Qedium/lean-init-ide/discussions/categories/doc-tavern-文档酒馆).

**Maintenance boundary**: deterministic CI (`pnpm run verify:docs`, `pnpm run verify:manifest`, `pnpm run format:check`, `lake build`) enforces mechanical truth on every PR. Doc Tavern runs on demand (or for periodic live-site empirical audits) and archives its reasoning in locked Discussions—external web scanners (PSI, Globalping) never block per-commit PR CI.

## Execution Modes (Dynamic Routing, Per-Repo Domain Plugins & Full-House)

- **Dynamic Routing Mode（动态路由模式，默认）**: The front-end **Dispatch Router** (`personas/00_dispatch_router.md`) inspects the target repository, diff surface, and Diátaxis quadrant, activates whichever critics concrete risk warrants alongside the 3 mandatory anchors (**no hardcoded headcount floor or cap**—a narrow change may activate 1 critic, while a multi-surface change may activate more), enforces co-activation pairs (`08`+`18`, `09`+`10`, `09`+`17`, `10`+`11`), and dispatches **Evidence Pre-flight Probes** ("No Data, No Mic").
- **Per-Repo Domain Plugin Roundtable（单仓领域插件圆桌）**: For focused repository-specific reviews, each Qedium repo mounts its domain-specific plugin critic(s) from [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md) on top of the org anchors (`00` Dispatch Router + `07` Fact-Checker + `01` Tavern Keeper), pairing with relevant org critics when cross-surface risk applies.
- **Full-House Mode（全量模式，仅仓库主人显式触发）**: Reserved strictly for owner-triggered major milestones (`"全量模式"` / `"Full-House Mode"`). Activates **all 13 org critics** in parallel (all 16 Qedium org roles plus applicable repo domain plugins).
- **Strict Blind Context Isolation & Zero-Quota Reporting**: Every activated critic runs in its own isolated context/subagent (1 persona = 1 subagent, never role-switching in a single context), reports every real defect backed by exact file/line or probe evidence with **no defect-count quota** (returning `LGTM` with verified paths/commands when clean), and gates release on a **binary Pass / Fail** check in [RUBRIC.md](RUBRIC.md).

## Diátaxis & Surface Routing for Qedium

Before opening a review thread, classify the target into one primary role so audiences and engineering layers do not collide:

| Quadrant / Surface                          | Qedium Target Paths                                                                                                                                        | Primary Audience                                     | Hard Rules                                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Landing / Positioning**                   | `README.md`, `README.zh-CN.md`, `Qedium/.github/profile/README*.md`                                                                                        | First-time visitors, students, evaluators            | 30-second positioning, concrete problem solved, honest comparison vs. local `elan` + VS Code / Lean4Web, direct launch path. No raw internal ops jargon above the fold. |
| **Tutorial**                                | `lean-init-ide`: `src/i18n/lesson-catalog.ts`, `src/games/`, `docs/getting-started/`                                                                       | Math/CS freshmen & Lean 4 beginners                  | Guided 5-minute path from opening the browser to a first proof and `.lean` export. Plain intuition before formal terminology.                                           |
| **How-to Guide**                            | `lean-init-ide`: `docs/OPERATIONS*.md`, `docs/DEVELOPMENT*.md`; `lean4-wasm`: build/release recipes                                                        | Instructors, self-hosters, frontend/Wasm integrators | Copy-pasteable task recipes (Cloudflare Pages / Wrangler self-hosting, `COOP/COEP` headers, custom lessons, manifest consumption).                                      |
| **Reference**                               | `lean-init-ide`: `docs/ARCHITECTURE*.md`, `docs/AXIOMATIC-REAL*.md`, `docs/MATHLIB-SUBSET*.md`; `lean4-wasm`: `RELEASES.md`; `lean-techcore`: module specs | Lean 4 / Mathlib power users & toolchain maintainers | High-precision specs, exact Wasm64/Wasm32 boundaries, memory ceilings, kernel axiom guarantees, and glossary anchors.                                                   |
| **Internal Ops / CI & Engineering Entropy** | `GOVERNANCE.md`, `docs/DECISIONS*.md`, `.github/workflows/`, `.github/actions/`, `scripts/verify-*`, `*.test.ts`, `src/`, `package.json`, `AGENTS.md`      | Contributors, operators, and auditors                | Audited for governance drift, Actions supply-chain hygiene, and AI-induced "append-only" bloat ("只加不减") across CI, tests, dead code, and dependencies.              |
| **Live Browser, $0 Perf & Security**        | `src/views/`, `src/runtime/`, `src/sw/`, `functions/`, `public/_headers`, `infra/kofi-relay/`, deployed URL                                                | End users & site reliability                         | Requires live Playwright, PSI/Globalping/CDP, and header/audit probes before critiquing; strictly respects $0/mo free-tier limits and COOP/COEP isolation.              |

## Suite Contents

- [SOP.md](SOP.md) — Dynamic Routing vs. Full-House protocol, strict 1-persona-per-subagent blind critique, zero-quota evidence-grounded reporting, Evidence Pre-flight Gate ("No Data, No Mic"), locked GitHub Discussions archive, and boundary ledger rules.
- [RUBRIC.md](RUBRIC.md) — Binary Pass / Fail release gate, Fact-Checker zero-veto policy, and qualitative review lenses (no 0–5 numerical scoring theater).
- [DOMAIN_PLUGINS.md](DOMAIN_PLUGINS.md) — 4-repo domain plugin registry (`lean-init-ide`, `lean4-wasm`, `lean-techcore`, `.github`) mounting repo-specific critics onto the org base anchors.
- **16 Organization Roles (3 Mandatory Anchors + 13 Selectable Critics; IDs `12`–`16` reserved for cross-org systems/ABI/crypto/formal suites)**:
  - _Mandatory Anchors (3)_:
    - [00_dispatch_router.md](personas/00_dispatch_router.md) — Dispatch Router (Front-End Triage, Co-Activation & Probe Architect)
    - [01_tavern_keeper.md](personas/01_tavern_keeper.md) — Tavern Keeper (Lead Architect, Moderator & Escalation Holder)
    - [07_fact_checker.md](personas/07_fact_checker.md) — Fact-Checker (Zero-Hallucination Scribe)
  - _Selectable Critic Pool (13)_:
    - [02_novice_reader.md](personas/02_novice_reader.md) — Math/CS Freshman Novice (Plain-Language Stress Tester)
    - [03_lean_mathlib_veteran.md](personas/03_lean_mathlib_veteran.md) — Lean 4 / Mathlib Veteran & Instructor (Domain Skeptic)
    - [04_wasm_frontend_integrator.md](personas/04_wasm_frontend_integrator.md) — Frontend / WebAssembly Integrator (Adoption & Self-Hosting Reviewer)
    - [05_hn_red_team.md](personas/05_hn_red_team.md) — Cynical Hacker News Red Team (Doc-Claim Anti-Hype Reviewer)
    - [06_meta_governance_critic.md](personas/06_meta_governance_critic.md) — Meta-Governance Critic (Multi-Repo Issue–Discussion–Docs Auditor)
    - [08_cicd_test_entropy_critic.md](personas/08_cicd_test_entropy_critic.md) — Engineering Entropy & Dependency Critic (CI/CD, Tests, Dead Code & Deps Anti-Bloat)
    - [09_browser_ux_resilience_critic.md](personas/09_browser_ux_resilience_critic.md) — Browser UX & Resilience Critic (Google/Web.dev, Real-User Friction & Fault Recovery)
    - [10_perf_hosting_benchmark_critic.md](personas/10_perf_hosting_benchmark_critic.md) — Zero-Cost Performance & Hosting Benchmark Critic ($0/mo Empirical Auditor)
    - [11_security_supply_chain_critic.md](personas/11_security_supply_chain_critic.md) — Security & Supply-Chain Critic (CSP/COOP/COEP, SRI/SHA, Edge & Actions Boundaries)
    - [17_worker_lsp_storage_state_auditor.md](personas/17_worker_lsp_storage_state_auditor.md) — Worker, LSP & Storage State-Machine Auditor (Concurrency, Wasm64/32 Memory & OPFS/SW Durability)
    - [18_code_architecture_debt_refactorer.md](personas/18_code_architecture_debt_refactorer.md) — Code Architecture & Tech-Debt Refactorer (God-File Splits, Coupling & Type Contracts)
    - [19_i18n_ssg_editor_a11y_auditor.md](personas/19_i18n_ssg_editor_a11y_auditor.md) — i18n, SSG/SEO & Editor IME/A11y Auditor (Locale Splitting, SEO Parity & CJK/Unicode Input)
    - [20_artifact_mirror_pipeline_auditor.md](personas/20_artifact_mirror_pipeline_auditor.md) — Cross-Repo Artifact & Mirror Pipeline Auditor (Toolchain Pins, Chunking & R2/ModelScope Parity)
