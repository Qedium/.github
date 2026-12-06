# Qedium / `.github`

Organization control plane for **[Qedium](https://github.com/Qedium)** — community health defaults, shared CI composite actions, and automated profile & sponsor wall pipelines.

## Contents

| Path                                                                                                                                                                             | Purpose                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`profile/`](profile/README.md)                                                                                                                                                  | Organization landing page (`README.md` / [`README.zh-CN.md`](profile/README.zh-CN.md)) with daily synced issue signals |
| [`GOVERNANCE.md`](GOVERNANCE.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) · [`SECURITY.md`](SECURITY.md) · [`SUPPORT.md`](SUPPORT.md) | Organization-wide community health and governance defaults inherited across repositories                               |
| [`.github/actions/`](.github/actions/README.md)                                                                                                                                  | Shared CI composite actions (`node-pnpm`, `actionlint`, `audit-prod-deps`) reused across Qedium repos                  |
| [`sponsorkit/`](sponsorkit/) & [`infra/kofi-relay/`](infra/kofi-relay/)                                                                                                          | Automated sponsor wall rendering (Afdian + Ko-fi webhook relay)                                                        |

## Repositories

- **[Qedium Organization](https://github.com/Qedium)** — Organization overview
- **[Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide)** — Browser-native Lean 4 interactive tutorial & web IDE
- **[Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm)** — Lean 4 `wasm32` / `wasm64` toolchain and runtime foundry
