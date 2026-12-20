# Contributing to Qedium

Thanks for helping make formal verification free and browser-native. This repository (`Qedium/.github`) only holds the organization profile and automation control plane; day-to-day work happens in the three project repositories (`lean-init-ide`, `lean4-wasm`, and `lean-techcore`).

## Where does my contribution belong?

| Topic                                                                                        | Repository                                                             |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| IDE UI, Monaco/LSP frontend, the 27 interactive lessons, challenge arenas, i18n              | [Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide/issues) |
| `wasm32` / experimental `wasm64` runtime, C++/Emscripten build chain, LSP worker, memory, CI | [Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm/issues)       |
| Zero-Mathlib, pure-`Init` Lean 4.36.0 mathematics & tactics core library (`nanoda`-verified) | [Qedium/lean-techcore](https://github.com/Qedium/lean-techcore/issues) |
| Organization profile wording, org-level community files, profile sync automation             | [Qedium/.github](https://github.com/Qedium/.github/issues)             |

When in doubt, open the issue in the repository that owns the failing code, not in this one.

## Ground rules

- **No cross-repository glue scripts.** The project repositories integrate exclusively through versioned runtime contracts (`config/lean4-runtime.json` and `config/lean4-wasm64-runtime.json` in `lean-init-ide`, and `wasm-foundry/config/upstream-packages.json` in `lean4-wasm` for `lean-techcore`).
- **Mechanical gates over prose.** Prefer deterministic CI checks and tests over documentation promises. Profiles are generated between `<!-- AUTO:START -->` / `<!-- AUTO:END -->` markers; never hand-edit inside them.
- **Keep tooling neutral.** Configuration must not assume a specific IDE or AI assistant.

## Typical workflow

1. Fork the target repository and create a focused branch.
2. Make the smallest change that solves the problem; keep unrelated refactors out.
3. Run the repository's documented checks (`format:check`, `lint`, `typecheck`, tests) before opening a PR.
4. Link the issue in the PR description and keep the change reviewable.

## Questions

Open a discussion in the relevant repository, or email [sumingkai1@outlook.com](mailto:sumingkai1@outlook.com).

---

# 为 Qedium 贡献

感谢你帮助推动免费、浏览器原生的形式化验证。本仓库（`Qedium/.github`）仅承载组织主页与自动化控制面，具体开发工作在三个项目仓库（`lean-init-ide`、`lean4-wasm`、`lean-techcore`）中进行。请按上方表格选择正确的仓库提交 Issue 或 PR；跨仓集成只允许通过版本化契约完成（`lean-init-ide` 的 `config/lean4-runtime.json` 与 `config/lean4-wasm64-runtime.json`，以及 `lean4-wasm` 锁定 `lean-techcore` 的 `wasm-foundry/config/upstream-packages.json`），禁止新增胶水脚本。`<!-- AUTO:START -->` 与 `<!-- AUTO:END -->` 之间的内容由 CI 自动生成，请勿手动修改。
