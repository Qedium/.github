# Qedium

**Math equity through zero-install formal verification.**  
Browser-native IDE, interactive curriculum, and standalone WebAssembly runtime for Lean 4 — running a real compiler and full LSP locally inside your browser.

🌐 **Live Demo**: [criticalthinking.de5.net](https://criticalthinking.de5.net) *(Backup: [lean-init-ide.pages.dev](https://lean-init-ide.pages.dev))* · ✉️ **Contact & Sponsorship**: [sumingkai1@outlook.com](mailto:sumingkai1@outlook.com) · [中文说明 / Chinese README](https://github.com/Qedium/lean-init-ide/blob/main/README.zh-CN.md)

## Repositories & Architecture

We keep the browser application and the WebAssembly compiler runtime strictly separated to minimize glue code and make contributing straightforward:

| Repository | Focus | Best For |
| --- | --- | --- |
| **[Qedium/lean-init-ide](https://github.com/Qedium/lean-init-ide)** | Browser-native Lean 4.36.0 IDE, 27 bilingual interactive lessons, challenge arenas, Monaco/LSP UI, and i18n | Educators, Lean learners, frontend devs, translators |
| **[Qedium/lean4-wasm](https://github.com/Qedium/lean4-wasm)** | Soft fork of `leanprover/lean4` targeting WebAssembly (`wasm32` / experimental `wasm64`), runtime build chain, and versioned asset manifests | Systems, C++/Emscripten, WebAssembly & CI engineers |

## Roadmap

- **Now**: Decouple frontend and runtime via versioned asset manifests (`Init` + on-demand `Std` / `Batteries`), stabilize `wasm64` memory management, and launch community i18n.
- **Next**: Extract a reusable headless WASM/LSP SDK for external math & CS education platforms, and expand the curated `Mathlib4` teaching subset.
- **Later**: Turnkey zero-install course sandboxes for universities, competitions, and independent learners worldwide.

## Help Wanted — Join Us

We are an independent project with limited personal bandwidth and compute. Volunteers are welcome across three tracks:

- 🧪 **Testing & Pedagogy (Lean Community / Zulip)**: Test lessons and challenges, report proof/UX issues, and help refine formal math curricula in [`lean-init-ide`](https://github.com/Qedium/lean-init-ide/issues).
- ⚙️ **WASM Runtime & Infrastructure (Systems / HN)**: Help maintain the `wasm32`/`wasm64` toolchain, optimize Worker memory & LSP performance, and streamline CI in [`lean4-wasm`](https://github.com/Qedium/lean4-wasm/issues).
- 🌍 **Internationalization (i18n)**: Help translate the UI and 27 interactive lessons into more languages (English, Chinese, Japanese, French, German, Spanish, etc.) in [`lean-init-ide`](https://github.com/Qedium/lean-init-ide/issues).

## Sponsorship, Grants & Commercial Services

Our open-source core remains free to advance math equity. To sustain CDN bandwidth, CI compute, and full-time development, we welcome both sponsorships and commercial collaborations:

- **Sponsors & Grants**: Support open-source formal verification infrastructure and free math education.
- **Custom Formal Math Education**: Turnkey zero-install browser sandboxes, custom interactive courseware, and automated grading panels for universities and institutions.
- **Formal Verification & Legacy Refactoring**: Consulting on Lean 4 formalization, critical logic verification, and legacy codebase refactoring.

Interested in sponsoring, investing, or working with us? Reach out at **[sumingkai1@outlook.com](mailto:sumingkai1@outlook.com)**.

*Disclaimer: Qedium is an independent open-source community project and is not affiliated with, endorsed by, or sponsored by Lean FRO. "Lean" is a trademark of Lean FRO and is used here strictly to describe compatibility with the Lean 4 programming language and proof assistant.*