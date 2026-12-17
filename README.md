# Qedium / `.github`

Organization control plane for **[Qedium](https://github.com/Qedium)** — community health defaults, shared CI composite actions, org-wide Doc Tavern v4 governance, and automated profile & sponsor wall pipelines.

## Contents

| Path                                                                                                                                                                             | Purpose                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [`profile/`](profile/README.md)                                                                                                                                                  | Organization landing page (`README.md` / [`README.zh-CN.md`](profile/README.zh-CN.md)) with daily synced issue signals                  |
| [`GOVERNANCE.md`](GOVERNANCE.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) · [`SECURITY.md`](SECURITY.md) · [`SUPPORT.md`](SUPPORT.md) | Organization-wide community health and governance defaults inherited across repositories                                                |
| [`governance/doc-tavern/`](governance/doc-tavern/README.md) · [`DOMAIN_PLUGINS.md`](governance/doc-tavern/DOMAIN_PLUGINS.md)                                                     | Canonical organization-wide **Doc Tavern v4** adversarial governance suite (12 roles) and 4-repo mini-roundtable domain plugin registry |
| [`.github/actions/`](.github/actions/README.md)                                                                                                                                  | Shared CI composite actions (`node-pnpm`, `actionlint`, `audit-prod-deps`, `ci-route`) reused across Qedium repos                       |
| [`sponsorkit/`](sponsorkit/) & [`infra/kofi-relay/`](infra/kofi-relay/)                                                                                                          | Automated sponsor wall rendering (Afdian + Ko-fi webhook relay)                                                                         |

## Repositories

- **[Qedium Organization](https://github.com/Qedium)** — Organization overview
- **[Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide)** — Browser-native Lean 4 interactive tutorial & web IDE
- **[Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm)** — Lean 4 `wasm32` / `wasm64` toolchain and runtime foundry
- **[Qedium/lean-techcore](https://github.com/Qedium/lean-techcore)** — Kernel-pure Lean 4 core formalizations and shared library layer
