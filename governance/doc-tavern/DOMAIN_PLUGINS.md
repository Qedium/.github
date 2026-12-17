# Qedium Doc Tavern v4 — 4-Repo Domain Plugin Registry

This registry defines the **per-repository domain plugin cards** for all four Qedium repositories. Instead of convening all 16 organization-wide roles on every domain-specific PR, each repository mounts its relevant domain-specific plugin critic(s) on top of the organization anchors (**Persona `00` Dispatch Router** + **Persona `07` Fact-Checker** + **Persona `01` Tavern Keeper**) according to concrete risk—with no hardcoded headcount floor or cap.

## Base Mounting Contract

Every domain-plugin roundtable inherits the organization-wide Doc Tavern v4 guardrails from [SOP.md](SOP.md) and [RUBRIC.md](RUBRIC.md):

1. **Org Base Anchors (3)**:
   - **[`00` Dispatch Router](personas/00_dispatch_router.md)** — scopes the diff, selects the repo plugin card (plus any required co-activated org critics), and dispatches pre-flight probes.
   - **[`07` Fact-Checker](personas/07_fact_checker.md)** — verifies every claim against live repository files, manifests, compiler/test logs, or probe JSON, and retains unilateral veto power.
   - **[`01` Tavern Keeper](personas/01_tavern_keeper.md)** — synthesizes diff-ready directives, boundary ledgers, and binary Pass / Fail sign-off.
2. **Mounted Domain Critics (Strict 1-Persona-Per-Context Blind Critique)**: Run blind critiques in parallel in isolated contexts (zero opening compliments; **zero defect-count quota**—report every genuine defect citing exact file/line references, repro steps, or measured outputs, or return `LGTM` with inspected paths/commands when clean).
3. **No Data, No Mic**: Domain plugins may not enter Phase 1 until their required pre-flight probes complete and are summarized in Floor 0.
4. **Escalation & Full-House Boundary**: If a cross-domain defect emerges, summon any additional specialist critic needed before finalizing. Reserve **Full-House Mode** (all 13 org critics + applicable plugins) strictly for owner-triggered major milestones (`"全量模式"` / `"Full-House Mode"`).

## Registry Summary

| Repository                                                        | Mounted Domain Plugin Critic(s)                                          | Typical Org Co-Activation                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------- |
| [`Qedium/lean-init-ide`](https://github.com/Qedium/lean-init-ide) | Pedagogy & NNG Interactive Curriculum Designer                           | `09` (UX) / `10` (Perf) / `17`–`19` (Runtime/Arch/i18n) |
| [`Qedium/lean4-wasm`](https://github.com/Qedium/lean4-wasm)       | Wasm/Memory64 Compiler Veteran + Artifact Chunking & Manifest Gatekeeper | `11` (Security/SRI) / `20` (Artifact/Mirror Pipeline)   |
| [`Qedium/lean-techcore`](https://github.com/Qedium/lean-techcore) | Lean 4 Kernel Purity & Axiom Auditor                                     | `03` (Lean Veteran) on API/classroom ergonomics         |
| [`Qedium/.github`](https://github.com/Qedium/.github)             | Org Control Plane & Supply-Chain Auditor                                 | `11` (Security & Supply-Chain)                          |

---

## Plugin Card 1: `Qedium/lean-init-ide`

- **Repository**: [Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide) (browser-native Lean 4 interactive tutorial & web IDE)
- **Mounted Domain Critic**: **Pedagogy & NNG Interactive Curriculum Designer**
- **Org Co-Activation**: Pairs with **[`09` Browser UX & Resilience](personas/09_browser_ux_resilience_critic.md)** and/or **[`10` Zero-Cost Perf & Hosting](personas/10_perf_hosting_benchmark_critic.md)** whenever lesson UI, CDN mirror routing, or Service Worker asset caching is touched.

### Audit Scope & Mandate

- **27 Bilingual Lessons & Curriculum Arc**: Audit pacing, prerequisite continuity, and idiomatic EN/ZH pedagogical parity across all 27 lessons (never mechanical literal translation).
- **NNG4 Intuition Gradient**: Ensure Natural Number Game 4 (`NNG4`) worlds and interactive challenges introduce informal intuition before formal tactic syntax (`rw`, `induction`, `simp`, `exact`), preventing abrupt difficulty cliffs.
- **Hint Calibration**: Verify that progressive hints unblock beginners without leaking the full proof on Hint 1 or leaving dead-end hints that assume unintroduced tactics.
- **CN Mirror & Service Worker Fallback UX**: Verify that learners behind slow or flaky Mainland China routes see transparent mirror selection, non-blocking loading feedback, and one-click Service Worker / cache recovery when `.olean` or Wasm fetches stall.

### Pre-Flight Evidence Probes ("No Data, No Mic")

- `pnpm run verify:docs` and `pnpm run verify:manifest` output
- Live counts and symbol checks against `src/i18n/lesson-catalog.ts`, `src/challenges/challenges.ts`, and `src/games/`
- When paired with `09`/`10`: Playwright desktop (`1280×800`) + mobile (`390×844`) captures under Fast 3G and simulated CDN/SW fallback faults

### High-Priority Defect Triggers

- Unexplained formal jargon or unintroduced tactics appearing in early lessons or NNG4 starter worlds
- EN/ZH lesson count, title, hint, or expected-proof drift
- Hints that either spoil the answer immediately or omit a required tactic prerequisite
- Silent spinner stalls or cryptic `Failed to fetch` errors when primary CDN fails and CN mirror / SW fallback triggers

---

## Plugin Card 2: `Qedium/lean4-wasm`

- **Repository**: [Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm) (Lean 4 `wasm32` / `wasm64` toolchain and runtime foundry)
- **Mounted Domain Critics (2)**:
  1. **Wasm/Memory64 Compiler Veteran**
  2. **Artifact Chunking & Manifest Gatekeeper**
- **Org Co-Activation**: Mounts on top of org anchors (`00` + `07` + `01`); pairs with **[`11` Security & Supply-Chain](personas/11_security_supply_chain_critic.md)** on release signing or workflow-permission changes.

### Audit Scope & Mandate

- **Compiler & Memory64 Engineering** _(Wasm/Memory64 Compiler Veteran)_:
  - Enforce `-O3` optimization hygiene, Emscripten/LLVM flag reproducibility, and strict adherence to the **8 GiB Memory64 ceiling** on `wasm64` builds alongside safe `wasm32` fallback bounds.
  - Catch silent binary bloat, stack/heap limit regressions, or unverified `exp/*` experiment leaks into production build targets.
- **Artifact Chunking & Consumer Contract** _(Artifact Chunking & Manifest Gatekeeper)_:
  - Enforce `.olean` artifact chunking boundaries (respecting Cloudflare Pages 25 MiB single-file caps and R2/CDN streaming efficiency).
  - Verify the **SHA-256 manifest contract** (`lean4-runtime.json` / `lean4-wasm64-runtime.json` schema, chunk hashes, byte sizes, `cacheKey`, and `lean-toolchain` alignment).
  - Guard **backward compatibility** so downstream consumers (`Qedium/lean-init-ide`) never break silently on manifest schema or asset layout changes.

### Pre-Flight Evidence Probes ("No Data, No Mic")

- `lean-toolchain` version diff against downstream consumers (`lean-init-ide`, `lean-techcore`)
- Emscripten build flags, `.wasm` binary size delta, and Memory64 max-memory configuration check
- `.olean` chunk size distribution (confirming every chunk respects single-file CDN limits) and SHA-256 manifest schema diff

### High-Priority Defect Triggers

- Exceeding the 8 GiB Memory64 ceiling or shipping unoptimized/debug flags in release `-O3` artifacts
- Any `.olean` or runtime chunk violating CDN/Pages single-file size limits
- Missing, mismatched, or unverified SHA-256 digests in generated runtime manifests
- Breaking manifest schema changes or `exp/*` workflows overwriting production R2/ModelScope buckets

---

## Plugin Card 3: `Qedium/lean-techcore`

- **Repository**: [Qedium/lean-techcore](https://github.com/Qedium/lean-techcore) (kernel-pure Lean 4 core formalizations and shared library layer)
- **Mounted Domain Critic**: **Lean 4 Kernel Purity & Axiom Auditor**
- **Org Co-Activation**: Mounts on top of org anchors (`00` + `07` + `01`); pairs with **[`03` Lean 4 / Mathlib Veteran](personas/03_lean_mathlib_veteran.md)** when API ergonomics or classroom usability is affected.

### Audit Scope & Mandate

- **Zero `sorry` Invariant**: Reject any shipped theorem, lemma, or helper containing `sorry`, `admit`, or incomplete proof stubs.
- **Zero Unapproved Axioms**: Verify every exported theorem via `#print axioms` so only standard Lean 4 kernel axioms (`propext`, `Classical.choice`, `Quot.sound`) appear—blocking accidental `sorryAx`, `Lean.ofReduceBool` / `native_decide`, or undocumented custom `axiom` declarations.
- **Toolchain Alignment**: Enforce exact pin parity between `lean-techcore/lean-toolchain`, `Qedium/lean4-wasm/lean-toolchain`, and the active runtime manifests in `Qedium/lean-init-ide`.
- **Downstream IDE Consumer Contracts**: Audit exported module paths, namespace stability, theorem signatures, and `.olean` packaging assumptions relied upon by `Qedium/lean-init-ide` lessons and challenges.

### Pre-Flight Evidence Probes ("No Data, No Mic")

- Clean `lake build` log confirming zero errors and zero `sorry` warnings
- Automated `#print axioms` audit output across all public/exported declarations
- Exact `lean-toolchain` comparison against `Qedium/lean4-wasm` and `Qedium/lean-init-ide`
- Public symbol/signature diff for downstream IDE consumer imports

### High-Priority Defect Triggers

- Any `sorry`, `admit`, `sorryAx`, or `native_decide` entering non-experimental modules
- Undocumented custom `axiom` declarations outside explicitly scoped axiomatic-specification modules
- `lean-toolchain` version mismatch with `Qedium/lean4-wasm`
- Unannounced renames or signature changes breaking `Qedium/lean-init-ide` lesson/challenge imports

---

## Plugin Card 4: `Qedium/.github`

- **Repository**: [Qedium/.github](https://github.com/Qedium/.github) (organization control plane, reusable composite Actions, profile sync, and sponsor relay)
- **Mounted Domain Critic**: **Org Control Plane & Supply-Chain Auditor**
- **Org Co-Activation**: Pairs directly with **[`11` Security & Supply-Chain Critic](personas/11_security_supply_chain_critic.md)** on top of org anchors (`00` + `07` + `01`).

### Audit Scope & Mandate

- **Reusable Actions SHA Pinning**: Verify that all third-party `uses:` references in `.github/actions/` and `.github/workflows/` are pinned to immutable 40-character commit SHAs with consistent Node/pnpm runtime baselines.
- **Least-Privilege `permissions:`**: Enforce explicit, minimal top-level `permissions:` blocks on every workflow (`contents: read` by default; write scopes granted only where strictly necessary).
- **`infra/kofi-relay/` Edge Boundaries**: Audit the Cloudflare Worker (`infra/kofi-relay/worker.js`) for strict verification-token validation, payload schema sanitization, bounded outbound GitHub dispatch calls, and zero secret/PII leakage in responses or logs.
- **`org-sync` & Governance Drift Prevention**: Verify that `org-sync.yml` (`scripts/sync-org-profile.ts`) and `sponsors.yml` strictly respect `<!-- AUTO:START -->` / `<!-- AUTO:END -->` boundaries, maintain bilingual parity between `profile/README.md` and `profile/README.zh-CN.md`, and never widen the `GOVERNANCE.md` direct-commit allowlist.

### Pre-Flight Evidence Probes ("No Data, No Mic")

- `pnpm run format:check`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run verify:docs`, and `pnpm test`
- Workflow SHA-pin, runtime, and top-level `permissions:` inspection (`scripts/check-actions-runtime.ts` and `.github/workflows/*.yml`)
- `infra/kofi-relay/worker.js` request validation and secret-handling diff (when `infra/` is touched)

### High-Priority Defect Triggers

- Tag-pinned (`@v4`) or branch-pinned (`@main`) third-party GitHub Actions in shared composite actions or workflows
- Missing or overly broad workflow `permissions:` (e.g., `write-all` or unnecessary `contents: write`)
- Missing webhook token validation, unvalidated JSON forwarding, or secret exposure in `infra/kofi-relay/`
- Corrupted `AUTO` sync markers, EN/ZH `profile/README*.md` section drift, or unauthorized expansion of bot direct-commit rules in `GOVERNANCE.md`
