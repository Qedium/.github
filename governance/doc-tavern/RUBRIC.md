# Doc Tavern v3 Scoring Rubric & Release Gate

Every rewritten document or audited governance, engineering, UX, performance, or security change must pass both deterministic repository checks (`pnpm run verify:docs`, `pnpm run format:check`, affected tests) and the Doc Tavern rubric below before merge.

## Scoring Scale (0–5 per Dimension)

| Score | Meaning                                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- |
| **5** | Publication-grade: crystal clear, honest, idiomatic, empirically verified, and zero unresolved friction.                          |
| **4** | Release-ready: minor polish possible, no misleading claims, audience blockers, regressions, or net bloat.                         |
| **3** | Needs revision: noticeable jargon wall, missing boundary condition, mixed Diátaxis roles, or unaddressed redundancy/friction.     |
| **2** | Major defect: confuses target readers, hides real limitations, drifts from live code, degrades CWV/UX, or adds append-only bloat. |
| **1** | Broken: factually wrong, unrunnable commands, broken fault recovery, or leaked security boundary.                                 |
| **0** | Unacceptable: hallucinated features, unbacked empirical claims, or Fact-Checker veto triggered.                                   |

## Evaluation Dimensions (5 Core + 4 Conditional)

1. **30-Second Clarity** (Novice Reader `02`)
   - Can a first-time visitor tell within 30 seconds what Qedium does, who it is for, and how to try it immediately?
2. **Jargon Elimination** (Novice Reader `02` & Tavern Keeper `01`)
   - Are internal implementation details (`Wasm64/Memory64`, `.olean` chunk manifests, `COOP/COEP`, `SharedArrayBuffer`, CI gate names) either explained in plain language or moved to Reference / How-to docs?
3. **Domain Veteran Credibility** (Lean/Mathlib Veteran `03` & Wasm Integrator `04`)
   - Does the document give experienced Lean 4 / Mathlib users and frontend/Wasm engineers concrete, non-fluffy answers on LSP fidelity, Mathlib 4 scope, Wasm64 vs. Wasm32 tradeoffs, and self-hosting prerequisites?
4. **Diátaxis Quadrant Purity** (Tavern Keeper `01` & Meta-Governance `06`)
   - Does the document stay strictly within its assigned quadrant without mixing tutorials, runbooks, ADRs, and marketing copy?
5. **Empirical Honesty** (HN Red Team `05` & Fact-Checker `07`)
   - Are every version number, module count, download size, benchmark condition, and "shipped vs. roadmap" boundary backed by live repository or probe evidence?
6. **Engineering & Dependency Entropy Hygiene** _(Conditional — scored when Persona `08` is active)_
   - Does the change avoid append-only bloat ("只加不减") across CI/CD, tests, dead code, and `package.json` dependencies without weakening real safety invariants?
7. **Browser UX & Fault Resilience** _(Conditional — scored when Persona `09` is active)_
   - Does the live UI pass Google/Web.dev CWV/a11y/mobile checks, eliminate real-user flow friction, and degrade gracefully with clear self-recovery under offline/CDN/Wasm failures?
8. **Zero-Cost Performance & Hosting Efficiency** _(Conditional — scored when Persona `10` is active)_
   - Are speed/caching/Wasm-boot recommendations backed by PSI, Globalping, HTTP header, and CDP numbers while staying strictly within **$0/month** permanent free-tier limits?
9. **Security & Supply-Chain Integrity** _(Conditional — scored when Persona `11` is active)_
   - Are CSP, `COOP/COEP`, SRI/SHA verification, `functions/` input boundaries, dependency hygiene, and GitHub Actions least-privilege permissions strictly preserved?

## Release Gate Policy

- **Pass condition**: Every **activated** persona awards **≥ 4 / 5** on all applicable dimensions **AND** the Fact-Checker issues **Zero Vetoes**.
- **Rejection rule**: Any single score **< 4** or any Fact-Checker veto blocks release and triggers another revision pass before final Sign-Off.
- **No silent trades**: Simplifying prose must never misstate facts, pruning bloat must never cut safety muscle, and performance tuning must never relax security headers or UX recovery.
