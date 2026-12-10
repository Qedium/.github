# Qedium

> **[English](https://github.com/Qedium)** | **简体中文**

**通过零安装形式化验证，推动数学平权。**  
Qedium 致力于打造 100% 浏览器本地运行的 Lean 4 WebAssembly 真编译器、完整 LSP 语言服务与交互式教学平台——无需配置本地环境、无需云端排队，打开网页就能写下由机器严格验证的数学证明。

- 🌐 **在线体验主站**：[criticalthinking.de5.net](https://criticalthinking.de5.net) _（备用站点：[lean-init-ide.pages.dev](https://lean-init-ide.pages.dev)）_
- ✉️ **赞助、投资与商务合作**：[sumingkai1@outlook.com](mailto:sumingkai1@outlook.com)

## 核心仓库与架构分工

为了减少胶水桥接、降低新人参与门槛，我们将**前端教学应用**与**底层 WASM 运行时**严格拆分为两个独立仓库，通过版本化资产契约对接：

| 仓库                                                                | 核心职责                                                                                                                   | 适合哪类协作者                                                 |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **[Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide)** | 浏览器原生 Lean 4.36.0 IDE、27 节双语课程、证明游戏（NNG4 / 集合论 / 逻辑）、挑战场与全量 Mathlib 4（10,035 模块）按需加载 | 数学/CS 教师与学生、Lean 爱好者、前端开发者、翻译志愿者        |
| **[Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm)**       | `leanprover/lean4` 的 WebAssembly 软 Fork（`wasm32` / 实验性 `wasm64`）、编译构建链与分片资产清单                          | 系统/编译器工程师、C++/Emscripten、WebAssembly 与 CI/CD 维护者 |

## 路线图（Roadmap）

- **当前阶段（Now）**：桌面端 `wasm64` 全量 Mathlib 4（10,035 模块）按需分片加载（8 GiB 上限）、全平台 `wasm32`（`Init` + `Std`/`Batteries` 按需挂载）、交互式证明游戏（NNG4 / 集合论 / 逻辑）与社区多语言共建。
- **下一阶段（Next）**：`wasm32` 分平台内存策略（iOS 1 GiB / 其他平台 4 GiB）、轻量教学扩展库（`Aesop` / `Plausible` / `Qq`）、Goal 假设 Diff 与 Playground 模板，以及跨仓清单自动同步 PR。
- **远期目标（Later）**：可复用无头 WASM/LSP SDK、SLSA 运行时签名溯源，以及面向全球高校与自学者的零安装教学沙盒。

<!-- AUTO:START -->
<!-- 由 scripts/sync-org-profile.ts 自动生成，请勿修改标记内部内容。 -->

### 实时动态 · 开放中的社区协作

#### 开放中的社区讨论（Discussions）

- [lean-init-ide#154 — \[i18n\] Community Internationalization: Translate UI, Lessons & Games / 社区多语言翻译征集](https://github.com/Qedium/lean-init-ide/discussions/154) · `General`
- [lean-init-ide#74 — Roadmap & Public TODO · 项目路线图与公开待办](https://github.com/Qedium/lean-init-ide/discussions/74) · `Announcements`
- [lean-init-ide#155 — \[Feedback\] Lesson Testing & Formal Math Pedagogy Review / 课程体检与教学法反馈](https://github.com/Qedium/lean-init-ide/discussions/155) · `General`
- [lean-init-ide#75 — Proof Arcade Community Challenges · 题库共创与社区挑战征集](https://github.com/Qedium/lean-init-ide/discussions/75) · `Ideas`

#### 开放中的工程悬赏（Help Wanted Issues）

- [lean-init-ide#127 — feat(i18n): 动态按需 Locale 架构与多语种（ja/de/fr/ko）SSG 扩展](https://github.com/Qedium/lean-init-ide/issues/127) · `i18n`
- [lean-init-ide#128 — feat(curriculum): 27 课双语（54 页）与 11 挑战 + 12 层证明爬塔 Lean 4.36 真核体检与测试攻坚](https://github.com/Qedium/lean-init-ide/issues/128) · `help wanted`
- [lean-init-ide#130 — test(coverage): 全仓单测分支覆盖率攻坚（→90%+）+ SW/OPFS/Wasm64 故障注入 + NNG E2E](https://github.com/Qedium/lean-init-ide/issues/130) · `help wanted`
- [lean-init-ide#161 — feat(playground): add Goal hypothesis diff highlight and one-click starter templates](https://github.com/Qedium/lean-init-ide/issues/161) · `help wanted`
- [lean-init-ide#160 — feat(games): extend natural-language Goal translator & autocomplete to Set Theory and Logic games](https://github.com/Qedium/lean-init-ide/issues/160) · `help wanted`
- [lean4-wasm#6 — \[Help Wanted\] Stabilize wasm64 Memory Management & Web Worker LSP Performance](https://github.com/Qedium/lean4-wasm/issues/6) · `help wanted`

_本区块由两仓 Discussions 与 Issues 自动刷新；问答、提案、翻译认领与教学反馈请走 Discussions，可由 PR 关闭的工程任务与缺陷走 Issues。_
<!-- AUTO:END -->

## 招募志愿者（Help Wanted）

目前项目由独立开发者发起，个人精力与 AI/CI 算力有限，诚邀志同道合的伙伴一起共建：

- 🧪 **教学测试与课程打磨**：在 [Discussion #155](https://github.com/Qedium/lean-init-ide/discussions/155) 中认领 27 节课程、NNG4 与挑战场的体验体检与教学法反馈（明确可复现的页面或代码缺陷请提在 [lean-init-ide Issues](https://github.com/Qedium/lean-init-ide/issues)）。
- ⚙️ **WASM 底层与 CI/CD 维护**：在 [lean4-wasm Issues](https://github.com/Qedium/lean4-wasm/issues) 中协助优化 `wasm64` 内存管理、Web Worker LSP 性能以及精简构建流水线。
- 🌍 **多语言国际化（i18n）**：协助校对中英文文案，或将界面、27 节课程与证明游戏翻译成日、法、德、西等更多语言，直接前往 [Discussion #154](https://github.com/Qedium/lean-init-ide/discussions/154) 认领。
- 🗺️ **公开路线图与题库共创**：在 [Discussion #74](https://github.com/Qedium/lean-init-ide/discussions/74) 查看排期与可认领任务，在 [Discussion #75](https://github.com/Qedium/lean-init-ide/discussions/75) 投稿 Proof Arcade 挑战题。

## 赞助、资助与商业合作（两条腿走路）

我们的开源核心永久免费，服务于“数学平权”的初衷；同时为了覆盖 CDN 带宽、CI 算力与全职研发成本，我们欢迎以下形式的资金支持与商业合作：

- **Ko-fi (USD / PayPal)**：https://ko-fi.com/androidpeople
- **爱发电（Afdian / CNY）**：https://ifdian.net/a/androidpeople
- **开源赞助 / 科研基金 / 早期投资**：支持零安装形式化验证基础设施与免费数学教育普及。
- **定制形式化数学教育方案**：面向高校、中学竞赛团队与教育机构，提供私有化/定制版零安装 Lean 教学沙盒、专属交互课纲与作业自动评测面板。
- **形式化验证与核心遗留系统重构**：承接基于 Lean 4 的关键算法/协议形式化建模验证，以及高复杂度核心业务代码的规范化重构与维护咨询。

如有赞助、投资或项目定制需求，请直接邮件联系：**[sumingkai1@outlook.com](mailto:sumingkai1@outlook.com)**。

[![赞助者墙](https://raw.githubusercontent.com/Qedium/.github/main/sponsorkit/sponsors.svg)](https://ifdian.net/a/androidpeople)

_独立性声明：Qedium 是一个独立的开源社区项目，与 Lean FRO 无隶属、背书或赞助关系。“Lean” 是 Lean FRO 的商标，此处仅用于客观描述本软件与 Lean 4 编程语言及定理证明器的兼容性。_
