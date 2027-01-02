# Qedium Project Governance

<h3>English | <a href="#简体中文">简体中文</a></h3>

## Overview

Qedium is an independent, non-commercial open-source initiative dedicated to zero-install, browser-native formal verification for Lean 4 (`Qedium/lean-init-ide`, `Qedium/lean4-wasm`, `Qedium/lean-techcore`, and `Qedium/.github`). At the current stage, Qedium is **not** a legal entity or commercial organization; it is maintained under a **single-maintainer (BDFL) model** assisted by automated CI/CD gates and AI coding agents.

## Roles & Decision-Making

- **Lead Maintainer (BDFL)**: Holds repository administration, release publishing, Cloudflare/ModelScope deployment credentials, and final merge authority across all Qedium repositories.
- **Contributors**: Anyone opening issues, improving curriculum pedagogy or i18n, reporting runtime diagnostics, or submitting pull requests.
- **Automation & AI Agents**: Agents operate on short-lived branches (`agent/*`, `feat/*`, `exp/*`), must pass all deterministic CI gates, and **never** push directly to protected default branches (`main`) or self-merge pull requests.
  - **Allowlisted machine-sync automation (`Qedium/.github` only)**: The scheduled `github-actions[bot]` workflows `org-sync.yml` (updating `AUTO` blocks in `profile/README*.md` via PR branch `chore/org-profile-sync`) and `sponsors.yml` (updating `sponsorkit/*` via PR branch `chore/sponsors-sync`) operate exclusively through pull requests with no direct pushes to `main`. All code, workflow, and governance changes also require pull requests.

### Evolving Toward Multi-Maintainer Governance

As external contributors become regular maintainers of specific subsystems (for example, `i18n`, curriculum review, or `wasm64` runtime work), subsystem review responsibilities can be delegated via `CODEOWNERS` and repository triage/write permissions while keeping release secrets strictly scoped.

## Change & RFC Process

1. **Routine fixes, docs, and i18n**: Open a pull request against the target repository; merge via **Squash and merge** once required CI checks pass.
2. **Cross-repository or architectural changes**: Document the decision in `docs/DECISIONS.md` (`lean-init-ide`) or `wasm-foundry/docs/DECISIONS.md` (`lean4-wasm`) before implementation.
3. **Heavy runtime experiments (`exp/*`)**: Follow the Experiment SOP in `Qedium/lean4-wasm/AGENTS.md` (`workflow_dispatch`-only triggers, no production R2/ModelScope overwrites, archive findings, and delete experiment branches within 7 days).
4. **Adversarial documentation, engineering & empirical audits (Doc Tavern v5.0)**: Major documentation rewrites, cross-repo governance audits, engineering entropy reviews, live UX/performance benchmarks, and security boundary reviews follow the organization-wide **Doc Tavern v5.0** universal core (`00`–`12`) plus the Qedium domain expert pack [`.github/tavern-experts.md`](.github/tavern-experts.md) (`D1`–`D6`), as summarized in the [organization pointer](governance/doc-tavern/README.md). Completed review verdicts and nightly relay logs are archived strictly in the local repository directory (`docs/governance/doc-tavern/INDEX.md` in `lean-init-ide`) — **never post machine logs or Doc Tavern entries to GitHub Discussions**.
5. **Non-blocking human-gate handoff & biweekly drift audit**: Once an agent's PR is `OPEN` (non-draft), clean & pushed, with CI green (or not failing) and carries a human-review gate label (`review:deep`, `impact:tcb`, `human:architecture`, `needs-human-review`), `scripts/trae-hook-guard.mjs` releases the active handoff gate immediately so the agent claims the next `agent:ready` issue instead of idling on human merge. The scheduled `.github/workflows/biweekly-arch-drift-audit.yml` runs `scripts/arch-drift-audit.ts` on the 1st and 15th of each month to track the human-review rate (target `<2%`, alert `>5%`), surface false-positive whitelist candidates, and flag core-file churn or stale locks (`>7d`).

## Sponsorship, Funding & Non-SLA Disclaimer

- **Voluntary support**: Ko-fi and Afdian sponsorships go strictly toward sustaining CDN bandwidth, CI compute, domain/infrastructure costs, and ongoing open-source maintenance.
- **No SLA / no warranty**: The public web IDE and WASM assets are provided "as is" under open-source licenses without commercial uptime guarantees unless separately agreed in writing.
- **Affiliation**: Qedium is an independent community project and is not affiliated with, endorsed by, or sponsored by Lean FRO.

---

<h2 id="简体中文">Qedium 项目治理规范</h2>

## 现阶段定位

Qedium 是一个非商业化的独立开源项目，致力于推进零安装、浏览器原生的 Lean 4 形式化验证（包含 `Qedium/lean-init-ide`、`Qedium/lean4-wasm`、`Qedium/lean-techcore` 与 `Qedium/.github`）。**现阶段 Qedium 尚未设立法律实体或全职团队**，采用 **单人核心维护（BDFL）+ 自动化机械门禁与 AI Agent 协作** 的轻量治理模式。

## 角色与决策机制

- **核心维护者（BDFL）**：掌握组织仓库管理、版本发布、Cloudflare / 魔搭部署凭据以及所有 PR 的最终合入决策权。
- **社区贡献者**：通过提交 Issue、课程勘误、多语言翻译（i18n）或 PR 参与共建。
- **自动化与 AI Agent**：仅可在独立分支（`agent/*`、`feat/*`、`exp/*`）工作，必须通过全部确定性 CI 门禁，**严禁直推受保护默认分支（`main`）或擅自合入 PR**。
  - **机器定时同步白名单自动化（仅限 `Qedium/.github`）**：`github-actions[bot]` 运行的定时工作流 `org-sync.yml`（仅更新 `profile/README*.md` 的 `AUTO` 托管区块，PR 分支 `chore/org-profile-sync`）与 `sponsors.yml`（仅更新 `sponsorkit/*`，PR 分支 `chore/sponsors-sync`）均通过 PR 合入 `main`，严禁直接推送 `main`；任何代码、工作流或治理文档修改同样必须走 PR。

随着稳定贡献者成长，未来可通过 `CODEOWNERS` 与细粒度仓库权限逐步授权子系统维护者，同时保持发布级 Secrets 的最小化隔离。

## 变更、实验与赞助边界

- **日常合并**：统一走 PR + 必选门禁全绿 + **Squash and merge** + 合并后自动删除分支；不强求额外审批人头数，避免阻塞单人维护节奏。
- **架构与跨仓变更**：先在对应仓库 `DECISIONS.md` 留下 ADR 记录，跨仓只通过版本化清单契约集成。
- **实验规范**：重型实验分支（`exp/*`）仅允许通过 `workflow_dispatch` 手动触发，禁止覆盖生产资产，完结后 7 天内归档并删分支。
- **对抗式文档与工程评审（Doc Tavern v5.0）**：面向重大文档重写、跨仓治理审计、工程熵减、浏览器体验与零成本性能实测及安全边界复核，统一遵循 **Doc Tavern v5.0** 通用内核（`00`–`12`）与 Qedium 领域专家外挂 [`.github/tavern-experts.md`](.github/tavern-experts.md)（`D1`–`D6`），详见[组织指针](governance/doc-tavern/README.md)。评审裁决与夜间接力台账统一归档于仓库本地目录（`lean-init-ide/docs/governance/doc-tavern/INDEX.md`），**严禁再向 GitHub Discussions 发布机器日志或酒馆帖**。
- **人工审批门禁非阻塞交接与双周架构熵增巡检**：Agent 的 PR 一旦处于 `OPEN`（非 Draft）、工作区干净已推送、CI 全绿（或未失败）且带有人工审批门禁标签（`review:deep`、`impact:tcb`、`human:architecture`、`needs-human-review`），`scripts/trae-hook-guard.mjs` 立即交接当前任务，让 Agent 转去认领下一个 `agent:ready` 任务，禁止空等人工合入；定时工作流 `.github/workflows/biweekly-arch-drift-audit.yml` 每月 1 日与 15 日调用 `scripts/arch-drift-audit.ts`，跟踪人工审占比（目标 `<2%`，`>5%` 告警）、误报白名单候选、核心文件高频改动与超过 7 天的陈旧锁。
- **赞助与免责声明**：Ko-fi / 爱发电赞助仅用于 CDN 流量、CI 算力、域名等开源基础设施维护；开源站点与运行时按“现状”提供，不附带商业 SLA 承诺；Qedium 与 Lean FRO 无隶属或官方赞助关系。
