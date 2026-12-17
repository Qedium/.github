# Doc Tavern v4 Release Gate & Review Lenses

## 简体中文

文档酒馆（Doc Tavern v4）取消主观的「0–5 分自我打分」形式主义，统一采用**二元放行门禁（Binary Pass / Fail Release Gate）**。改动只有在同时满足以下三项硬门槛时才允许放行：

### 放行门槛（Binary Release Gate · Pass / Fail）

1. **事实核查官零红牌（`07_fact_checker` 一票否决）**：不存在虚构命令、错误符号名、将未落地特性写成已支持、缺少实测探针依据的性能/UX/安全断言，或误删真实安全不变量。
2. **实证阻塞项清零或建单追踪**：盲审与核查阶段确认的每一项阻塞缺陷均已在当前 PR 中修复，或显式转为公开追踪 Issue（标注 `human:architecture` / `agent:ready`），且仓库确定性 CI / 本地校验（`pnpm run verify:docs`、`pnpm run format:check`、`lake build`、受影响测试）全部通过。
3. **双语事实同步（文档类）**：中英文文档保持事实、命令、版本号与边界 100% 同步，各自按母语技术写作习惯自然表达，拒绝生硬机翻。

### 评审观察维度（定性镜头，不打分）

以下维度用于提示评审关注点，不要求逐项打分：

- **30 秒可读性与去黑话（`02` / `01`）**：入口页能否让新访客快速理解 Qedium 的定位与上手路径，避免首屏堆砌内部实现术语。
- **领域老炮与集成可信度（`03` / `04`）**：LSP/内核保真度、Mathlib 4 范围、Wasm64 vs. Wasm32 取舍与自托管前提（`COOP/COEP`、`SharedArrayBuffer`）是否坦诚清晰。
- **Diátaxis 象限纯净度与元治理一致性（`01` / `06`）**：文档是否严守单一象限职责，跨仓规则与清单是否保持单一真源。
- **实证诚实（`05` / `07`）**：版本号、模块数、体积、实测基准与「已发布能力 vs 规划路线图」边界是否均有活仓或探针证据支撑。
- **工程与依赖熵减（`08` 激活时）**：是否避免「只加不减」的 CI、测试、死代码与依赖膨胀，且绝不削弱真实安全不变量。
- **浏览器 UX 与韧性（`09` 激活时）**：真实浏览器 CWV/无障碍/移动端体验与离线/CDN/Wasm 故障自恢复是否可靠。
- **零成本性能与托管效率（`10` 激活时）**：优化建议是否均有 PSI/Globalping/HTTP 头/CDP 实测数据支撑，并严格守住 **$0/月** 免费额度边界。
- **安全与供应链完整性（`11` 激活时）**：CSP、`COOP/COEP`、SRI/SHA 校验、边缘函数输入边界、依赖卫生与 GitHub Actions 最小权限是否完好无损。

---

## English Release Gate (v4)

Doc Tavern v4 uses a **binary Pass / Fail release gate** rather than subjective 0–5 numerical self-scoring. Every audited documentation, governance, engineering, UX, performance, or security change passes **only** when all three hard conditions hold:

1. **Zero Fact-Checker Vetoes (`07_fact_checker`)**: No invented scripts/commands, wrong symbol names, unshipped features presented as shipped, ungrounded empirical claims ("No Data, No Mic"), or dropped safety invariants.
2. **Verified Blockers Resolved or Tracked**: Every verified blocking defect is either fixed in the diff or explicitly tracked in a follow-up public GitHub Issue (`human:architecture` / `agent:ready`), and deterministic repository checks (`pnpm run verify:docs`, `pnpm run format:check`, `lake build`, affected tests) pass.
3. **Bilingual Factual Parity (Docs)**: English and Simplified Chinese documentation stays 100% factually aligned on commands, versions, symbols, and boundaries while reading naturally in each language.

### Qualitative Review Lenses (No Numeric Scoring)

Reviewers apply these lenses qualitatively without numeric scoring theater:

- **30-Second Clarity & Jargon Hygiene** (`02`, `01`)
- **Domain Veteran & Integrator Credibility** (`03`, `04`)
- **Diátaxis Quadrant Purity & Meta-Governance Consistency** (`01`, `06`)
- **Empirical Honesty** (`05`, `07`)
- **Engineering & Dependency Entropy Hygiene** _(when `08` is active)_
- **Browser UX & Fault Resilience** _(when `09` is active)_
- **Zero-Cost Performance & Hosting Efficiency** _(when `10` is active; strictly $0/month)_
- **Security & Supply-Chain Integrity** _(when `11` is active)_

**No silent trades**: Simplifying prose must never misstate facts, pruning bloat must never cut safety muscle, and performance tuning must never relax security headers or UX fault recovery.
