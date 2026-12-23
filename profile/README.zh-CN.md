# Qedium

> **[English](https://github.com/Qedium)** | **简体中文**

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25445877.svg)](https://doi.org/10.5281/zenodo.25445877) [![ORCID](https://img.shields.io/badge/ORCID-0009--0008--2312--6913-A6CE39?style=flat-square&logo=orcid&logoColor=white)](https://orcid.org/0009-0008-2312-6913)

**通过零安装形式化验证，推动数学平权。**  
Qedium 打造 100% 浏览器本地运行的 Lean 4.36.0 WebAssembly 真编译器、完整 LSP 语言服务与交互式证明课程——无需配置本地工具链、无需云端排队，打开网页即可写下由机器严格验证的数学证明。

🌐 **在线主站**：[criticalthinking.de5.net](https://criticalthinking.de5.net) · **备用站点**：[lean-init-ide.pages.dev](https://lean-init-ide.pages.dev)

## 核心仓库与架构

我们将浏览器前端应用、底层 WebAssembly 编译运行时与纯 `Init` Lean 核心库拆分为三个独立仓库，通过版本化资产契约解耦，减少胶水代码并让协作者聚焦各自领域：

| 仓库                                                                | 核心职责                                                                                                                   | 适合哪类协作者                                                 |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **[Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide)** | 浏览器原生 Lean 4.36.0 IDE、27 节双语课程、证明游戏（NNG4 / 集合论 / 逻辑）、挑战场与全量 Mathlib 4（10,035 模块）按需加载 | 数学/CS 教师与学生、Lean 爱好者、前端开发者、翻译志愿者        |
| **[Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm)**       | `leanprover/lean4` 的 WebAssembly 软 Fork（`wasm32` / 实验性 `wasm64`）、分片资产构建链与版本化发布清单                    | 系统/编译器工程师、C++/Emscripten、WebAssembly 与 CI/CD 维护者 |
| **[Qedium/lean-techcore](https://github.com/Qedium/lean-techcore)** | 零 Mathlib、纯 `Init` 的 Lean 4.36.0 数学与策略核心库（经 `nanoda` 核验）                                                  | 形式化数学作者、策略开发者、Lean 内核审计者                    |

```mermaid
flowchart LR
  T["lean-techcore<br/>纯 Init Lean 核心与策略库"]
  W["lean4-wasm<br/>软 Fork 与分片资产构建"]
  C["版本化资产契约<br/>Manifest · SHA-256 · olean 分片"]
  I["lean-init-ide<br/>同源 /cdn/ · R2 · 浏览器 Web Worker LSP"]
  T -->|"upstream-packages.json"| W --> C --> I
```

## 路线图

- **Now（已落地）**：桌面端 `wasm64` 全量 Mathlib 4（10,035 模块）按需分片加载（8 GiB 上限）、全平台 `wasm32` 分平台内存策略（iOS 1 GiB / 桌面 4 GiB，`Init` + 按需挂载 `Std` / `Batteries`）、27 节双语课程、交互式证明游戏（NNG4 / 集合论 / 逻辑）与社区多语言共建。
- **Next（近期推进）**：轻量 `wasm32` 教学扩展库（`Aesop` / `Plausible` / `Qq`）、Goal 假设 Diff 与 Playground 模板、更多社区语种扩展，以及跨仓资产清单自动同步 PR。
- **Later（远期演进）**：可复用无头 WASM/LSP SDK、SLSA 签名运行时发布，以及面向全球高校与自学者的零安装教学沙盒。

## 社区协作与参与

<!-- AUTO:START -->
<!-- 由 scripts/sync-org-profile.ts 自动生成，请勿修改标记内部内容。 -->

### 实时动态 · 开放中的社区协作

#### 开放中的社区讨论（Discussions）

- [lean-init-ide#155 — \[Feedback\] Lesson Testing & Formal Math Pedagogy Review / 课程体检与教学法反馈](https://github.com/Qedium/lean-init-ide/discussions/155) · `General`
- [lean-init-ide#75 — Proof Arcade Community Challenges · 题库共创与社区挑战征集](https://github.com/Qedium/lean-init-ide/discussions/75) · `Ideas`
- [lean-init-ide#154 — \[i18n\] Community Internationalization: Translate UI, Lessons & Games / 社区多语言翻译征集](https://github.com/Qedium/lean-init-ide/discussions/154) · `General`
- [lean-init-ide#74 — Roadmap & Public TODO · 项目路线图与公开待办](https://github.com/Qedium/lean-init-ide/discussions/74) · `Announcements`

> 审计归档：[Doc Tavern（文档酒馆）归档入口](https://github.com/Qedium/lean-init-ide/discussions/categories/doc-tavern-%E6%96%87%E6%A1%A3%E9%85%92%E9%A6%86)（只读对抗式评审纪要）

#### 开放中的工程悬赏（Help Wanted Issues）

- [lean-init-ide#127 — feat(i18n): 动态按需 Locale 架构与多语种（ja/de/fr/ko）SSG 扩展](https://github.com/Qedium/lean-init-ide/issues/127) · `i18n`

_本区块由 Qedium 各公开仓库 Discussions 与 Issues 自动刷新；问答、提案、翻译认领与教学反馈请走 Discussions，可由 PR 关闭的工程任务与缺陷走 Issues。_
<!-- AUTO:END -->

欢迎直接认领上方的开放讨论或工程任务：教学反馈、题库共创与多语言翻译请走 **Discussions**，前端与课程改动请提交至 [`lean-init-ide`](https://github.com/Qedium/lean-init-ide)，WASM 运行时与 CI 改动请提交至 [`lean4-wasm`](https://github.com/Qedium/lean4-wasm)，纯 `Init` 核心与策略库改动请提交至 [`lean-techcore`](https://github.com/Qedium/lean-techcore)。详见[贡献指南](https://github.com/Qedium/.github/blob/main/CONTRIBUTING.md)与[社区支持](https://github.com/Qedium/.github/blob/main/SUPPORT.md)。

## 赞助与合作

我们的开源核心永久免费，服务于“数学平权”的初衷；赞助与机构合作用于支持项目的持续研发与长期维护。

- **开源赞助**：[Ko-fi（USD / PayPal）](https://ko-fi.com/androidpeople) · [爱发电（Afdian / CNY）](https://ifdian.net/a/androidpeople)
- **科研资助、定制教学沙盒与形式化验证咨询**：[sumingkai1@outlook.com](mailto:sumingkai1@outlook.com)
- **研究归档与维护者 ORCID**：[aiXiv 形式化验证研究归档仓](https://github.com/androidpoeple-research-bot/aixiv-research) · [ORCID 0009-0008-2312-6913](https://orcid.org/0009-0008-2312-6913)

[![赞助者墙](https://raw.githubusercontent.com/Qedium/.github/main/sponsorkit/sponsors.svg)](https://ifdian.net/a/androidpeople)

_独立性声明：Qedium 是一个独立的开源社区项目，与 Lean FRO 无隶属、背书或赞助关系。“Lean” 是 Lean FRO 的商标，此处仅用于客观描述本软件与 Lean 4 编程语言及定理证明器的兼容性。_
