# 组织级共享 Composite Actions

供 `Qedium/*` 各仓库复用的最小公共流程片段。

## 提供的 Action

| Action            | 作用                                                               | 关键输入                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `node-pnpm`       | 安装 pnpm + Node、启用 pnpm 缓存、按需冻结安装                     | `node-version`（默认 `24`）、`pnpm-version`（默认 `12.18.0`）、`cache-dependency-path`、`working-directory`、`install`、`prefer-offline` |
| `actionlint`      | 用固定摘要的 actionlint 镜像校验工作流                             | `working-directory`                                                                                                                      |
| `audit-prod-deps` | `pnpm audit --prod` 依赖漏洞门禁                                   | `working-directory`、`audit-level`（默认 `high`）、`registry`（默认官方源）                                                              |
| `ci-route`        | Fail-closed CI 路由清单执行器（`qedium-ci-routes-v1`，零外部依赖） | `manifest`（默认 `.github/ci-routes.json`）、`event`、`base`、`head`、`working-directory`                                                |

## 引用方式

跨仓引用必须固定到不可变 ref，**不要用 `@main`**（main 变动会立刻影响所有仓库）：

```yaml
# 推荐：固定 commit SHA，由 Dependabot 的 github-actions 生态自动升级
- uses: Qedium/.github/.github/actions/node-pnpm@<40位SHA> # v1
  with:
    cache-dependency-path: wasm-foundry/pnpm-lock.yaml
    working-directory: wasm-foundry
```

同仓（`Qedium/.github` 自身）可用相对路径：`uses: ./.github/actions/node-pnpm`。

## 设计约束

- **自包含**：只用远程 action、`${{ github.action_path }}` 与 `run`，不使用指向调用方仓库的 `./` 相对路径。
- **不吞错**：`audit-prod-deps` 命中阈值即非零退出；`node-pnpm` 的安装步骤不加 `continue-on-error`；`ci-route` 遇未知顶层目录、工作流/清单改动或缺失 diff 边界时自动 fail-closed 切全量。
- **审计走官方源**：`registry` 默认 `https://registry.npmjs.org`，避免镜像源不支持 audit 的 POST 而误判通过。
- **版本默认值跟随现状**：Node `24` / pnpm `12.18.0` 与两个项目仓一致；`Qedium/.github` 自身目前用 Node `26`，
  接线时显式传 `node-version: '26'` 即可保持行为不变。

## 接线时的注意点

- `lean-init-ide` 的 `static` job 有按改动分档的条件 step，替换 setup 时要保留 `if:` 条件。
- `lean4-wasm` 已有仓内 `setup-foundry`；建议让它内部改为调用本 action，避免两套工具链并存。
- 替换后必需检查名（`静态检查` / `单元测试` / `构建产物` / `浏览器端到端` 等）不得变化，否则分支保护会失效。
