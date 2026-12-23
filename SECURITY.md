# Security Policy

Qedium runs a Lean 4 compiler and language server entirely inside the browser. Security reports are treated seriously and handled privately.

## Reporting a vulnerability

- **Preferred:** use GitHub Private Vulnerability Reporting on the affected repository (`Qedium/lean-init-ide`, `Qedium/lean4-wasm`, `Qedium/lean-techcore`, or `Qedium/.github`) under the **Security** tab.
- **Alternative:** email [sumingkai1@outlook.com](mailto:sumingkai1@outlook.com) with a subject starting with `[SECURITY]`.
- **Do not** open public issues, discussions, or pull requests that disclose an unpatched vulnerability.

Please include the affected repository and commit, a description of the impact, and a minimal reproduction if possible.

## In scope

- The `wasm32` / experimental `wasm64` Lean compiler runtime and its build chain.
- The in-browser LSP worker, Web Worker messaging, and memory management.
- Asset manifest / runtime contract integrity (`config/lean4-runtime.json`, `config/lean4-wasm64-runtime.json`) and CDN distribution.
- CI/CD workflows and supply-chain configuration in any Qedium repository.
- Any code path that can escape the browser sandbox or execute untrusted content outside the page origin.

## Out of scope

- Denial of service caused by intentionally huge or malicious Lean inputs without a sandbox escape.
- Vulnerabilities in upstream `leanprover/lean4` that are reproducible there without Qedium-specific changes — please report those upstream.
- Issues requiring the victim to install a modified local build or to disable browser security features.

## Response

We aim to acknowledge reports within 3 business days, agree on a disclosure timeline, and credit reporters who wish to be named once a fix ships. Please allow a reasonable remediation window before any public disclosure.

## Supported versions

Security fixes target the current `main` branch and the latest published runtime contract. Older tagged builds may not receive backports.
