# Zen Workbench 桌面端（Tauri v2）正式设计文档

- **文档版本**：v1.1（已吸收独立架构与安全审评的全部 P0/P1/P2 修订）
- **日期**：2026-12-30
- **状态**：待最终确认（Ready for Final Sign-off）
- **适用基线**：
  - 前端仓库：`zen-workbench`（`master` @ `3b3b6b4`，`contracts/workbench-v1.openapi.json` v0.34.0，45 paths / 47 operations）
  - 后端基线：`zen-agent` @ `v0.34.0`（`zen-personal` 纯 Rust 二进制，零后端改动接入）
- **首发平台**：Windows（NSIS `.exe` + WiX `.msi`）、macOS（`.dmg` + `.app`）

---

## 1. 背景、目标与不可违背红线

### 1.1 当前仓库与后端基线核查结论

对当前 `zen-workbench` 与同级 `zen-agent v0.34.0` 源码交叉核查确认以下事实，桌面端架构严格建立在真实契约之上：

| 模块 | 实测基线现状 | 桌面端复用与对接方式 |
| --- | --- | --- |
| `contracts/workbench-v1.openapi.json` | OpenAPI 3.1.0，v0.34.0，`zen.workbench/v1`，45 paths / 47 ops，由 `scripts/check-contract.mjs` 做 SHA-256 与红线校验 | 桌面端 REST + SSE 全量遵循同一契约，零契约分叉 |
| `zen-agent` (`zen-personal` v0.34.0) | 纯 Rust CLI/服务：`init-profile --root-dir <ws_dir>` 生成 `<ws_dir>/.zen-agent/service.json`（默认 `bind_address = 127.0.0.1:50051`、`semantic_memory` 默认关闭）；`serve --profile-dir <dir> --bind-address 127.0.0.1:0` 启动服务并写 `<profile>/runtime/workbench.json`（`zen.workbench.runtime/v1`） | **严格零后端改动（方案 A）**：桌面壳通过 `externalBin` 内置 `zen-personal`，不强制打包 ORT 动态库与模型权重，`semantic_memory` 沿用后端按需 manifest 校验初始化 |
| `packages/sdk`（`@zen-agent/workbench-sdk`） | 已定义 `WorkbenchTransportKind = 'browser-same-origin' \| 'browser-cors' \| 'tauri'`、`WorkbenchTransport`、`WorkbenchClient`（47 ops）、`AgentInstanceRegistry`、SSE 解析器与重连状态机 `connectSessionEventStream` | 新增 `TauriIpcTransport`（`kind = 'tauri'`，`supportsCrossPortInstances = true`），通过依赖注入保持零 `@tauri-apps/api` 硬依赖 |
| `packages/ui`（`@zen-agent/workbench-ui`） | 提供 `<ZenWorkbenchApp />`、`WorkbenchHeader`、`WorkbenchHostPlugin` 与 `useWorkbenchStore`；注意 `McpPanel`/`OpsAndMetricsPanel`/`MemoryPanel` 的 `useEffect` 仅依赖 `[client]`，且 `!connected` 会渲染 `ConnectUnlockView` | **严格保持 `packages/ui` 0 行改动**：由 `DesktopApp` 外层拦截未连接/加载/错误态，并通过 `key={`${activeInstanceId}:${switchEpoch}`}` + 重建 `WorkbenchClient` 重挂实现彻底隔离 |
| `apps/web`（`@zen-agent/workbench-web`） | Vite 6 + React 19 + Tailwind CSS v4 独立静态 SPA，面向 `zen-personal [local_workbench].static_dir` | 保持纯静态 Web 构建不变，零 Tauri 依赖污染 |

### 1.2 架构目标

1. **零门槛一键启动**：用户双击安装并启动桌面端后，自动初始化默认工作区（如 `~/ZenWorkspace`）并直接进入工作台主界面，无需手工启动 CLI、无需复制粘贴 64 位十六进制 `bootstrap_token`。
2. **多工作区按需托管**：支持随时打开/切换本机任意目录，后台按工作区维度管理 `zen-personal` sidecar，智能复用外部已运行进程，并对桌面壳托管进程实施上限控制与 Busy-Aware LRU 优雅回收。
3. **零 Token 暴露通信**：`bootstrap_token` 全生命周期驻留于 Rust 壳受保护内存中（`Zeroizing<String>`），绝不进入 WebView JS、DOM 或任何前端存储。
4. **后台任务保护与零孤儿进程**：关闭主窗口默认最小化到系统托盘，保护运行中的异步 Shell / Subagent 任务；托盘「彻底退出」终止全部托管子进程，确保不误杀外部独立启动的 `zen-personal`。

### 1.3 不可违背红线（Hard Constraints）

1. **`zen-agent` 纯 Rust 零前端依赖 & v1 严格零后端改动红线（方案 A）**：`zen-agent` 仓库零前端/Tauri 依赖，v1 桌面端直接对接 `zen-agent v0.34.0` 现有二进制，不依赖后端改动；`service.json` 的 `local_workbench` 块由桌面壳幂等补全（仅预留可选的 `init-profile --enable-local-workbench` 未来增强探测）。
2. **零 Token 暴露红线**：`bootstrap_token` 严禁通过 Tauri Command 返回值、Event、Channel、URL、错误消息或日志泄露给 WebView 或磁盘日志。
3. **`packages/ui` 0 行改动红线**：`apps/desktop` 不修改 `packages/ui` 任何代码，完全由 `DesktopApp` 外层状态拦截、`key` 强制重挂、`TauriIpcTransport`、`AgentInstanceRegistry` 与 `WorkbenchHostPlugin` 完成集成。
4. **Fail-Closed 安全红线**：遇到 `auth.mode != "local_dev_single_user"`（含 `team_enforced` 或缺失 `auth`）、`feishu != null`、非法 `service.json`、非回环监听地址、符号链接/Junction 或超限（> 16 KiB）的 `workbench.json` 时，必须 fail-closed 拒绝启动或接入并向用户明确提示，严禁静默绕过或覆盖用户配置。
5. **不打包模型权重与冗余动态库红线**：`zen-personal v0.34.0` 在 `semantic_memory` 开启时按自有 `artifact_dir` + `identity_manifest` SHA-256 校验按需加载（且不读取 `ORT_DYLIB_PATH`），因此 v1 桌面安装包仅携带 `zen-personal` `externalBin`，不打包 embedding 模型权重或未被读取的 ORT 动态库。

---

## 2. 整体架构与 Monorepo 拓扑

### 2.1 分层架构总览

```mermaid
flowchart TB
    subgraph WebView["apps/desktop WebView (React 19 + Vite 6)"]
        DesktopApp["DesktopApp 外层协调器\n(拦截 loading/switching/error, 管理 switchEpoch 与 key 重挂)"]
        Plugin["desktopWorkspacePlugin\n(WorkbenchHostPlugin.headerActions: Open Folder + 引擎徽标)"]
        ZenUI["packages/ui: ZenWorkbenchApp (严格 0 行改动)"]
        Registry["packages/sdk: AgentInstanceRegistry (仅存 instanceId, clone 驱动响应式)"]
        TauriTransport["packages/sdk: TauriIpcTransport (kind='tauri', crossPort=true)"]
        DesktopApp --> ZenUI
        DesktopApp --> Plugin
        DesktopApp --> Registry
        ZenUI --> TauriTransport
    end

    subgraph TauriRust["apps/desktop/src-tauri (Rust 原生壳)"]
        IPC["IPC Commands + Tauri v2 Channel\n(workbench_fetch / open_sse / close_sse / desktop_*)"]
        Tray["System Tray + Single Instance + Close-to-Tray + macOS Reopen"]
        ProfileMgr["Profile Bootstrap & Fail-Closed Validator\n(校验 auth.mode / feishu / loopback / allowed_origins)"]
        Discovery["Hardened workbench.json Reader\n(逐级防软链, <=16KiB, Zeroizing<Vec<u8>> -> Zeroizing<String>)"]
        Pool["SidecarPool (Managed Cap=2 Busy-Aware LRU + AttachedExternal Reuse)"]
        StateStore["desktop-state.json (原子持久化)"]
        IPC --> Pool
        Tray --> Pool
        Pool --> ProfileMgr
        Pool --> Discovery
        Pool --> StateStore
    end

    subgraph LocalLoopback["本机回环进程 (gRPC 127.0.0.1:0 + Workbench 127.0.0.1:0)"]
        ManagedA["zen-personal (Managed #1)\nserve --profile-dir <wsA>/.zen-agent --bind-address 127.0.0.1:0"]
        ManagedB["zen-personal (Managed #2)\nserve --profile-dir <wsB>/.zen-agent --bind-address 127.0.0.1:0"]
        ExternalC["zen-personal (AttachedExternal)\n外部已启动, 退出/LRU 永不终止"]
    end

    TauriTransport -- "Tauri invoke / Channel\n(仅传 instance_id, 零 token)" --> IPC
    IPC -- "reqwest (no_proxy, no_redirect, max 16MiB)\n注入 Bearer + 按白名单决定 Origin" --> ManagedA
    IPC -- "reqwest (no_proxy, no_redirect)" --> ManagedB
    IPC -- "reqwest (no_proxy, no_redirect)" --> ExternalC
```

### 2.2 Monorepo 新增与调整目录结构

```text
zen-workbench/
├── docs/
│   └── specs/
│       └── 2026-12-30-zen-workbench-desktop-tauri-design.md   # 本文档
├── scripts/
│   ├── check-contract.mjs                                     # 既有 OpenAPI 契约检查
│   └── stage-sidecar.mjs                                      # [新增] zen-personal 二进制拉取与 SHA256 校验脚本
├── packages/
│   ├── sdk/
│   │   ├── src/transport/
│   │   │   ├── types.ts                                       # 既有 WorkbenchTransport 契约（不变）
│   │   │   ├── browser.ts                                     # 既有 BrowserFetchTransport（不变）
│   │   │   ├── tauri.ts                                       # [新增] TauriIpcTransport（零 @tauri-apps/api 硬依赖）
│   │   │   └── index.ts                                       # 导出 TauriIpcTransport
│   │   └── tests/
│   │       └── tauri_transport.test.ts                        # [新增] TauriIpcTransport Vitest 契约测试
│   └── ui/                                                    # [严格 0 行改动] 完全复用
├── apps/
│   ├── web/                                                   # [不变] 纯静态 Web 入口
│   └── desktop/                                               # [新增] @zen-agent/workbench-desktop
│       ├── package.json                                       # 含 typecheck / test / dev / build，兼容 pnpm -r
│       ├── index.html
│       ├── tsconfig.json
│       ├── vite.config.ts
│       ├── vitest.config.ts
│       ├── src/
│       │   ├── main.tsx                                       # 挂载 DesktopApp，注入 @tauri-apps/api 适配器
│       │   ├── DesktopApp.tsx                                 # 启动引导、错误拦截、switchEpoch + key 重挂协调器
│       │   ├── styles.css                                     # @import "tailwindcss"; + @source "../../../packages/ui/src";
│       │   └── desktop/
│       │       ├── bridge.ts                                  # Tauri desktop_* 命令与事件类型封装
│       │       ├── workspacePlugin.tsx                        # WorkbenchHostPlugin (Open Folder + 引擎徽标)
│       │       ├── DesktopLoadingView.tsx                     # 启动与切工作区过渡态（屏蔽 ConnectUnlockView 闪烁）
│       │       └── DesktopErrorView.tsx                       # Fail-Closed / 启动失败 / 401 恢复页面
│       ├── tests/
│       │   └── desktop_app.test.tsx                           # [新增] 多工作区切换零泄漏 & 零 ConnectUnlockView 回归测试
│       └── src-tauri/
│           ├── Cargo.toml
│           ├── build.rs
│           ├── tauri.conf.json                                # csp + devCsp + externalBin + NSIS/MSI/DMG/APP
│           ├── capabilities/
│           │   └── default.json                               # Tauri v2 最小权限 Capability 清单
│           ├── icons/                                         # Windows .ico / macOS .icns / Tray 图标
│           ├── binaries/                                      # [.gitignore] stage-sidecar 产出的 zen-personal-<triple>
│           └── src/
│               ├── main.rs
│               ├── lib.rs                                     # Tauri Builder、single-instance、tray、Reopen、IS_QUITTING 退出钩子
│               ├── error.rs                                   # 强类型 DesktopError（结构化 error_code + 脱敏）
│               ├── state.rs                                   # desktop-state.json 原子读写与最近工作区管理
│               ├── profile.rs                                 # 默认工作区创建、init-profile、service.json 幂等补全与 Fail-Closed 校验
│               ├── discovery.rs                               # 逐级防软链 / <=16KiB / Zeroizing 的 workbench.json 读取器
│               ├── sidecar.rs                                 # SidecarPool（托管上限=2 Busy-Aware LRU、外部复用、零孤儿清理）
│               ├── sse.rs                                     # Rust SSE 帧解析器（对齐 parser.ts）、SseRegistry 与 CancellationToken
│               ├── ipc.rs                                     # workbench_* 与 desktop_* Tauri Commands
│               └── tray.rs                                    # 系统托盘菜单、最小化到托盘与「彻底退出」
└── .gitignore                                                 # 忽略 apps/desktop/src-tauri/binaries/ 与 target/
```

---

## 3. 后端基线、Sidecar 打包与产物 Staging 方案

### 3.1 `zen-agent v0.34.0` 后端对接约定（严格零后端改动）

1. **CLI 启动命令与多实例无端口冲突（解决 gRPC `50051` 冲突）**：
   - Profile 初始化：
     ```text
     zen-personal init-profile --root-dir <ws_dir>
     ```
     （该命令在 `<ws_dir>/.zen-agent` 下生成 `service.json`，默认写入 `"bind_address": "127.0.0.1:50051"`。）
   - 托管 Sidecar 启动：
     ```text
     zen-personal serve --profile-dir <ws_dir>/.zen-agent --bind-address 127.0.0.1:0
     ```
     通过 `--bind-address 127.0.0.1:0` 在进程启动时覆盖 `service.json` 的默认 gRPC 端口 `50051`，配合 `local_workbench.listen_address = "127.0.0.1:0"`，确保多工作区并行托管（Cap = 2）以及与外部已占 `50051` 的 `zen-personal` 共存时**绝不发生 `AddrInUse` 端口冲突**。
2. **回环 HTTP 策略与条件式 `Origin` 注入**：
   - `zen-agent-http`（`workbench/auth.rs`）对**不携带 `Origin` 头**的本地回环请求直接放行；若携带 `Origin` 头，则必须精确命中 `allowed_origins` 列表（否则返回 `403 workbench.origin_denied`）。
   - 因此，Rust `reqwest` 客户端按 `workbench.json` 中的 `allowed_origins` 决策：
     - 若 `allowed_origins` 包含 `"tauri://localhost"`（托管实例必然包含），附带 `Origin: tauri://localhost`；
     - 若接入外部独立启动的 `zen-personal`（例如仅配了 `static_dir` 或 `http://127.0.0.1:5173`）且其 `allowed_origins` 不含 `"tauri://localhost"`，则**省略 `Origin` 头**，避免误触发 403。
   - 共享回环 `reqwest::ClientBuilder` 强制配置：
     - `.no_proxy()`：防止用户系统 HTTP 代理 / VPN 劫持 `127.0.0.1` 流量；
     - `.redirect(reqwest::redirect::Policy::none())`：禁止任何 HTTP 重定向，防止 SSRF 或 Token 随 30x 泄露。
3. **关于 `local-embeddings` 与 ONNX Runtime（方案 A）**：
   - 经核查 `zen-agent v0.34.0`（`onnx.rs` / `identity.rs`），当前版本 `zen-personal` **并不读取 `ORT_DYLIB_PATH`**，且 `init-profile` 默认关闭 `semantic_memory`；开启时由后端在 `semantic_memory.artifact_dir` 下通过 `identity_manifest` SHA-256 校验后按需 `ort::init_from(...)` 加载。
   - 因此 v1 遵循**方案 A（严格零改动 `zen-agent v0.34.0`）**：桌面壳不注入无效的 `ORT_DYLIB_PATH`、不打包死文件 `resources/ort/`、不打包 embedding 模型权重，完全沿用 `zen-personal` 原生按需初始化机制。若后续版本决定开箱启用跨平台本地语义检索，可在 `zen-agent` 侧补充小改动后平滑接入（见 §9）。

### 3.2 `externalBin` 与双平台安装包配置

| 目标平台 | Tauri Target Triple | `externalBin` 路径（`tauri.conf.json` 配置 `["binaries/zen-personal"]`） | 安装包目标（`bundle.targets`） |
| --- | --- | --- | --- |
| Windows x64 | `x86_64-pc-windows-msvc` | `binaries/zen-personal-x86_64-pc-windows-msvc.exe` | `["nsis", "msi"]`（`.exe` + `.msi`） |
| Windows ARM64（可选扩展） | `aarch64-pc-windows-msvc` | `binaries/zen-personal-aarch64-pc-windows-msvc.exe` | `["nsis", "msi"]` |
| macOS Apple Silicon | `aarch64-apple-darwin` | `binaries/zen-personal-aarch64-apple-darwin` | `["dmg", "app"]`（`.dmg` + `.app`） |
| macOS Intel | `x86_64-apple-darwin` | `binaries/zen-personal-x86_64-apple-darwin` | `["dmg", "app"]` |

- **macOS 签名与公证要点**：签名步骤须覆盖主程序与 `Contents/MacOS/zen-personal` sidecar（启用 Hardened Runtime 并保留必要 entitlements），构建脚本执行 `codesign --verify --deep --strict` 校验。

### 3.3 `scripts/stage-sidecar.mjs` 解耦 Staging 脚本设计

新增跨平台 Node.js 脚本 `scripts/stage-sidecar.mjs`（零第三方依赖，仅用 Node 内置模块），彻底解耦 `zen-workbench` 与 `zen-agent` 的构建仓库耦合：

1. **本地模式（开发联调）**：
   ```bash
   node scripts/stage-sidecar.mjs \
     --source local \
     --zen-agent-dir ../zen-agent \
     [--bin /explicit/path/to/zen-personal] \
     [--target x86_64-pc-windows-msvc]
   ```
   定位 `<zen-agent-dir>/target/release/zen-personal[.exe]`，计算 SHA-256，复制到 `apps/desktop/src-tauri/binaries/zen-personal-<target>[.exe]`（Unix 下确保 `0755` 可执行位）。
2. **GitHub Release 模式（CI 与标准发布）**：
   ```bash
   node scripts/stage-sidecar.mjs \
     --source release \
     --repo <owner>/zen-agent \
     --version v0.34.0 \
     --target aarch64-apple-darwin \
     [--checksums-file /path/to/SHA256SUMS.txt]
   ```
   下载目标 Release 归档及 `SHA256SUMS.txt`（可选读取 `ZEN_AGENT_RELEASE_TOKEN`），**先校验 SHA-256 再解压落盘**；任何不匹配立即 fail-closed 退出并清理临时目录。
3. **完整性校验模式（`--verify`）**：
   - Staging 完成后在 `apps/desktop/src-tauri/binaries/.staged-manifest.json` 记录 `version`、`target`、`binary_filename`、`binary_sha256`、`staged_at`。
   - `tauri build` 前置钩子与 CI 运行 `node scripts/stage-sidecar.mjs --verify --target <triple>`，校验磁盘文件与 manifest 哈希一致，防止打包错架构或过期二进制。
   - `apps/desktop/src-tauri/binaries/` 加入 `.gitignore`，严禁将二进制提交进仓库。

---

## 4. 一键启动、Profile 引导与多工作区托管

### 4.1 首次双击与常规启动时序

```mermaid
sequenceDiagram
    actor User as 用户
    participant OS as OS / SingleInstance
    participant Rust as Tauri Rust Shell
    participant State as desktop-state.json
    participant Pool as SidecarPool
    participant Sidecar as zen-personal
    participant App as DesktopApp (WebView)
    participant UI as ZenWorkbenchApp (0 行改动)

    User->>OS: 双击启动 Zen Workbench
    OS->>Rust: single-instance 校验（若已运行则唤醒旧窗口并退出新进程）
    App->>App: 渲染 DesktopLoadingView（此时不挂载 ZenWorkbenchApp）
    App->>Rust: invoke("desktop_bootstrap")
    Rust->>State: 加载 desktop-state.json（缺失则自动创建 ~/ZenWorkspace）
    Rust->>Pool: ensure_workspace(target_dir)
    Pool->>Pool: 校验 service.json（auth.mode / feishu / loopback Fail-Closed）
    alt 外部已有活跃 zen-personal (workbench.json PID 存活且 /capabilities 200)
        Pool-->>Rust: 返回 AttachedExternal WorkspaceHandle（零 token）
    else 需桌面壳托管启动
        Pool->>Pool: 若 Managed 数已达上限 2，Busy-Aware LRU 回收最久未用空闲槽位
        Pool->>Sidecar: spawn("zen-personal serve --profile-dir <ws>/.zen-agent --bind-address 127.0.0.1:0")
        Sidecar-->>Pool: 原子写入 <ws>/.zen-agent/runtime/workbench.json
        Pool->>Pool: 安全读取 workbench.json（逐级防软链/<=16KiB/Zeroizing）并探活 /capabilities
        Pool-->>Rust: 返回 Managed WorkspaceHandle（零 token）
    end
    Rust->>State: 原子更新 last_workspace_path 与 recent_workspaces
    Rust-->>App: BootstrapResult { active_workspace, recent_workspaces, sidecar_summary }
    App->>App: 新建 TauriIpcTransport + WorkbenchClient + AgentInstanceRegistry
    App->>App: initClient() + await connectWithCredentials("tauri://instance/<id>")
    App->>UI: connected=true 后再挂载 <ZenWorkbenchApp key={id:epoch} />（零闪烁直进主界面）
```

### 4.2 `desktop-state.json` 持久化格式

存储路径：`app.path().app_data_dir()/desktop-state.json`（Windows `%APPDATA%\ai.zen-agent.workbench\desktop-state.json`，macOS `~/Library/Application Support/ai.zen-agent.workbench/desktop-state.json`）。

```json
{
  "schema_version": "zen.desktop.state/v1",
  "last_workspace_path": "C:\\Users\\alice\\ZenWorkspace",
  "recent_workspaces": [
    {
      "instance_id": "ws_9f86d081884c7d65",
      "path": "C:\\Users\\alice\\ZenWorkspace",
      "label": "ZenWorkspace",
      "last_opened_at": "2026-12-30T10:15:00Z"
    }
  ],
  "preferences": {
    "close_to_tray": true,
    "max_managed_sidecars": 2
  }
}
```

- **原子写入**：同目录临时文件 + `sync_all()` + 原子替换；文件损坏时备份为 `.corrupt.<timestamp>` 并安全回退至 `~/ZenWorkspace`。
- **确定性 `instance_id`**：对规范化后的工作区路径做 SHA-256 取前 16 位十六进制加 `ws_` 前缀。
- **最近工作区上限**：默认保留 12 条，支持从列表移除（仅删记录不删目录）。

### 4.3 Profile 初始化与 Fail-Closed 配置校验（`profile.rs`）

针对任意工作区目录 `<ws_dir>`，约定 profile 目录为 `<ws_dir>/.zen-agent`（与 `zen-personal init-profile --root-dir <ws_dir>` 一致），配置文件为 `<ws_dir>/.zen-agent/service.json`：

1. **目录与首次初始化**：
   - 默认工作区 `~/ZenWorkspace`（可通过测试环境变量 `ZEN_DESKTOP_DEFAULT_WORKSPACE` 覆盖）若不存在则自动创建。
   - 若 `<ws_dir>/.zen-agent/service.json` 不存在：执行 `zen-personal init-profile --root-dir <ws_dir>`（预留可选探测 `--enable-local-workbench`，不支持则无标志执行），随后对生成的 `service.json` 幂等补全 `local_workbench` 块。
2. **既有 `service.json` 真实 Schema 严格校验（Fail-Closed）**：

| 检查项 | 真实 `zen-agent v0.34.0` 字段与判定条件 | 处理策略 |
| --- | --- | --- |
| JSON 语法与根节点 | 解析失败或根节点非 JSON Object | **Fail-Closed**（`desktop.invalid_service_config`），绝不覆写原文件 |
| 团队强制 / 非单机个人模式 | 缺失 `auth` 对象、或 `auth.mode != "local_dev_single_user"`（包括 `"team_enforced"` 与任何未知值） | **Fail-Closed**（`desktop.team_enforced`），拒绝启动或接入 |
| 飞书/企业通道配置 | 存在 `feishu` 且非 `null` | **Fail-Closed**（`desktop.team_enforced`），拒绝以个人桌面模式接入 |
| 非回环地址 | `bind_address`（若存在）或 `local_workbench.listen_address`（若存在）解析后非 `127.0.0.1` / `::1` | **Fail-Closed**（`desktop.non_loopback_config`） |
| 显式禁用工作台 | `local_workbench.enabled == false` | **Fail-Closed**（`desktop.local_workbench_disabled`），不静默改写用户显式禁用 |
| 缺失 `local_workbench` 块（或未设 `enabled`） | 上述安全校验全部通过，且缺少 `local_workbench` | 保留原文件其余全部字段不变，原子补全合法块（严格符合 `#[serde(deny_unknown_fields)]`）：<br>`"local_workbench": { "enabled": true, "listen_address": "127.0.0.1:0", "allowed_origins": ["tauri://localhost"] }` |
| 已有 `local_workbench.enabled == true` 但 `allowed_origins` 为空且 `static_dir` 为空 | 满足后端 `validate_local_workbench_profile_syntax` 必填约束 | 仅在 `allowed_origins` 为空数组且 `static_dir` 为 `null`/缺失时，幂等补入 `"allowed_origins": ["tauri://localhost"]` |

### 4.4 `SidecarPool`：外部复用、Busy-Aware LRU（上限 2）与零孤儿生命周期

#### 核心数据结构

```rust
pub enum SidecarOwnership {
    /// 由桌面壳拉起并全权托管生命周期
    Managed(ManagedChildHandle),
    /// 外部独立启动的活跃 zen-personal，仅只读接入，退出/LRU 绝不终止
    AttachedExternal,
}

pub enum SlotLifecycle {
    Starting,
    Ready,
    Draining,
    Dead,
}

pub struct SidecarSlot {
    pub instance_id: String,
    pub workspace_path: PathBuf,
    pub profile_dir: PathBuf,
    pub ownership: SidecarOwnership,
    pub listen_addr: SocketAddr,          // 严格满足 listen_addr.ip().is_loopback()
    pub allowed_origins: Vec<String>,     // 来自 workbench.json，决定是否发送 Origin 头
    pub workspace_id: String,             // 来自 GET /api/workbench/v1/capabilities 探活响应
    pub pid: u32,
    pub epoch: u64,                       // 每次重建/401刷新递增，用于并发 401 去重
    token: Zeroizing<String>,             // 私有字段，仅 ipc 模块读取，Debug 恒输出 "[REDACTED]"
    pub last_used_at: Instant,
    pub active_sse_streams: usize,
    pub pending_eviction: bool,
    pub lifecycle: SlotLifecycle,
}
```

#### 并发幂等、外部复用与 `profile_in_use` 竞争处理

1. **Per-Workspace Singleflight 锁**：同一 `instance_id` 的并发 `ensure_workspace` 请求串行化，避免重复拉起 sidecar。
2. **外部活跃进程优先探测（`AttachedExternal`）**：
   - 调用 `discovery::read_workbench_discovery(&workspace_path)` 安全读取 `<ws_dir>/.zen-agent/runtime/workbench.json`。
   - 若文件合法且满足：(a) OS 级 `pid` 存活；(b) 使用读取出的 `token`（按 `allowed_origins` 规则决定是否带 `Origin`）探活 `GET /api/workbench/v1/capabilities` 返回 HTTP 200 且 `schema_version == "zen.workbench/v1"` -> 直接以 `SidecarOwnership::AttachedExternal` 接入，`workspace_id` 取自 `/capabilities` 响应。
   - **硬不变量**：`AttachedExternal` **不计入**托管上限 2，且永不接收终止信号、永不清理其 `workbench.json`。
3. **受管 Sidecar 拉起与 `profile_in_use` 回退**：
   - 启动 `zen-personal serve --profile-dir <ws_dir>/.zen-agent --bind-address 127.0.0.1:0`（Windows 设 `CREATE_NO_WINDOW` 并立即加入 Win32 Job Object；macOS 设 `setpgid(0, 0)`）。
   - 捕获子进程 `stderr` 至 8 KiB 有界环形缓冲区（脱敏后用于诊断）。
   - 若子进程因抢占 `<profile>/service-owner.lock` 失败返回 `profile_in_use`（说明外部进程刚启动尚未写完 `workbench.json`），执行最多 3 秒（每 200ms 一次）的外部发现重试；若成功探测到活跃外部进程，平滑转为 `AttachedExternal` 复用，而非报错中断。
   - 正常启动后每 100ms 轮询 `workbench.json`（超时 15s），直到读到 `pid == child.id()` 且 `/capabilities` 返回 200 后置为 `Ready`。

#### Busy-Aware LRU 回收策略（托管上限默认 2）

1. **范围**：仅统计 `SidecarOwnership::Managed` 槽位（默认上限 `2`，配置合法区间 `[1, 4]`）。
2. **有界任务活跃度探测（避免 N+1 瓶颈）**：
   - 在非当前活跃的 `Managed` 槽位中按 `last_used_at` 升序评估候选槽位：
   - 若 `slot.active_sse_streams > 0` -> 直接判忙；
   - 否则在 **总超时 500ms** 内发起有界探测：
     1. `GET /sessions?limit=20`：若任意会话的 `latest_task_lifecycle_state` 为进行中非终态 -> 判忙；
     2. 并发对最近最多 3–5 个活跃会话查询 `GET /sessions/{id}/shell-runs`，同时查 `GET /programs/runs?limit=10`：若存在运行中 handle/run -> 判忙；
     3. **若探测超时或失败，保守判为忙态**，绝不因探测超时误杀正在跑的任务。
3. **淘汰决策**：
   - 优先淘汰最久未用且确认空闲的 `Managed` 槽位；
   - 若所有非当前 `Managed` 槽位均忙：允许临时软超额 `+1`，将该槽位标记 `pending_eviction = true`，由后台定时巡检（每 30s）待其空闲后自动回收；超过硬上限 `max + 2` 时才向前端提示由用户确认停止某个工作区引擎。
   - 被回收的工作区继续留在 `recent_workspaces` 与 `AgentInstanceRegistry` 中，再次切换时透明按需冷启动。

#### 系统托盘、macOS Dock 唤醒、跨平台停机与零孤儿保障

```mermaid
stateDiagram-v2
    [*] --> RunningVisible: 双击启动 / 托盘唤醒 / macOS Dock Reopen
    RunningVisible --> MinimizedToTray: 点击关闭按钮 (close_to_tray=true & !IS_QUITTING)\nprevent_close() + window.hide()
    MinimizedToTray --> RunningVisible: 托盘「显示主窗口」 / single-instance 二次启动\n或 macOS RunEvent::Reopen
    RunningVisible --> ShuttingDown: 托盘「彻底退出」 / Cmd+Q / OS 关机
    MinimizedToTray --> ShuttingDown: 托盘「彻底退出」 / OS 关机
    ShuttingDown --> [*]: 1. 置 IS_QUITTING=true\n2. 取消全部 SSE\n3. 仅终止 Managed 子进程(跳过 External)\n4. PID 匹配清理残留 workbench.json\n5. Zeroize tokens + 刷盘 state\n6. app.exit(0)
```

关键跨平台实现细节（与 `zen-agent v0.34.0` 行为严格一致）：
- **停机顺序守卫**：定义全局 `IS_QUITTING: AtomicBool`。点击托盘「彻底退出」或收到退出意图时，先置 `IS_QUITTING = true`（确保不再被 `CloseRequested` 拦截），在异步任务中完成 `SidecarPool::shutdown_all().await` 与 `desktop-state.json` 刷盘后，**最后才调用 `app.exit(0)`**，杜绝 `app.exit(0)` 跳过异步清理。
- **macOS Dock 唤醒**：在 `RunEvent::Reopen { has_visible_windows: false, .. }` 中调用 `window.unminimize()` + `window.show()` + `window.set_focus()`。
- **Windows 零孤儿与残留清理**：
  - 桌面壳启动时创建 Win32 **Job Object**（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），每个 `Managed` sidecar 启动后立即 `AssignProcessToJobObject`。
  - 鉴于 `zen-personal v0.34.0` 在 Windows 下仅监听 `ctrl_c()` 而 `CREATE_NO_WINDOW` 子进程无控制台无法接收 `Ctrl+C`，托管停机/LRU 回收不白等 5 秒超时，而是直接终止受管子进程（并等待进程句柄退出），随后执行 **PID 匹配的安全清理**：仅当 `<profile>/runtime/workbench.json` 可安全读取且其 `pid == terminated_pid` 时删除该残留文件，防止误删外部进程文件；即便桌面壳异常崩溃，Job Object 也保证 OS 内核回收全部受管子进程。
- **macOS 优雅退出**：
  - 每个 `Managed` sidecar 启动于独立进程组（`setpgid(0, 0)`）。
  - 停机/LRU 回收时向进程组发送 `SIGTERM`（`killpg`），等待最多 5 秒完成 `WorkbenchRuntimeGuard::drop()` 与状态落盘；超时升级 `SIGKILL` 并执行同款 PID 匹配残留 `workbench.json` 清理。
  - *透明边界说明*：在严格零改 `zen-agent v0.34.0` 前提下，macOS 正常退出与 `SIGTERM` 退出可保证零孤儿；若用户对桌面壳自身执行 `kill -9`（`SIGKILL`），彻底杜绝孤儿需后续在 `zen-agent` 增加父进程 stdin EOF 监听（列于 §9 可选增强）。
- **托盘菜单项**：`打开 Zen Workbench`、`打开文件夹...`、`最近工作区` 子菜单、状态只读行（`托管引擎：X/2 · 外部接入：Y`）、分隔线、`彻底退出 Zen Workbench`。

---

## 5. 零 Token 暴露 IPC 传输与 `packages/ui` 0 行改动集成

### 5.1 安全读取 `workbench.json`（`discovery.rs`）

1. **逐级防符号链接与 TOCTOU 防护**：
   - 从 `<ws_dir>` 逐级校验 `.zen-agent` -> `runtime` -> `workbench.json`，**每一级**都必须非符号链接/重解析点。
   - **Unix**：通过 `openat` 链式打开目录（`O_RDONLY | O_DIRECTORY | O_NOFOLLOW`）及最终文件（`O_RDONLY | O_NOFOLLOW`），从内核文件描述符消除路径切换 TOCTOU，并断言 `metadata.file_type().is_file()`。
   - **Windows**：逐级检查目录重解析属性（`FILE_ATTRIBUTE_REPARSE_POINT` 必须为 0），最终以 `FILE_FLAG_OPEN_REPARSE_POINT` 打开 `workbench.json` 并校验非重解析点且为常规文件。
2. **16 KiB 硬上限与内存零残留反序列化**：
   - 使用 `file.take(16 * 1024 + 1)` 读入 `Zeroizing<Vec<u8>>`；若字节数 `> 16_384` 立即拒绝返回 `desktop.discovery_oversized`。
   - **直接反序列化到强类型结构体**（禁止先反序列化为 `serde_json::Value` 造成堆上明文副本），严格匹配 `zen-agent v0.34.0` 的 `WorkbenchRuntimeDocument`：
     ```rust
     #[derive(Deserialize)]
     pub struct WorkbenchRuntimeDocument {
         pub schema_version: String,        // 必须 == "zen.workbench.runtime/v1"
         pub pid: u32,                      // 必须 > 0
         pub listen_address: String,        // 解析为 SocketAddr 且 ip().is_loopback()
         pub base_url: String,
         pub ui_url: Option<String>,
         pub static_ui_enabled: bool,
         #[serde(default)]
         pub allowed_origins: Vec<String>,
         pub bootstrap_token: Zeroizing<String>, // 严格校验 64-hex (^[0-9a-fA-F]{64}$)
         pub started_at: String,
     }
     ```
   - 注意：`WorkbenchRuntimeDocument` 不含 `workspace_id`，`workspace_id` 在探活 `GET /api/workbench/v1/capabilities` 时获取。

### 5.2 Tauri IPC 命令契约（REST + SSE + 401 统一刷新）

#### 1) REST 转发：`workbench_fetch` & `workbench_abort_fetch`

```rust
#[derive(Deserialize)]
pub struct WorkbenchFetchRequest {
    pub request_id: String,
    pub instance_id: String,               // 仅标识工作区，零 token
    pub method: HttpMethod,                // GET | POST | PUT | DELETE
    pub path: String,                      // 相对路径 + 可选 query，如 "/sessions/s1/files/search?q=.."
    pub body: Option<serde_json::Value>,
    pub headers: Option<HashMap<String, String>>,
}

#[derive(Serialize)]
pub struct WorkbenchFetchResponse {
    pub status: u16,
    pub body: Option<serde_json::Value>,   // 204/空体为 None；非 JSON 错误时为 None 并填充 raw_error_text
    pub raw_error_text: Option<String>,
}
```

Rust 层安全与边界规则：
- **分段路径消毒（不误杀合法 Query）**：
  1. 整串禁止包含 `#`、`\r`、`\n`、`\0` 等控制字符，且必须以 `/` 开头；
  2. 按第一个 `?` 拆分为 `(path_part, query_part)`；
  3. 仅对 `path_part` 按 `/` 切分并对每段做 percent-decode，严格拒绝 `.`、`..`、`\`、`\0`、`://`；
  4. `query_part` 保留原样透传（不误杀 `?q=..` 或 `?path=a..b.ts` 等合法文件搜索/读取请求）。
- **Header 强制隔离**：剥离并拒绝 JS 传入的 `authorization`、`host`、`origin`、`cookie`；Rust 侧强制注入 `Authorization: Bearer <Zeroizing token>`、`Accept: application/json`，并按 `slot.allowed_origins` 规则决定是否注入 `Origin: tauri://localhost`。
- **响应体大小上限**：流式读取响应体，设置 **16 MiB** 硬上限，防止异常大响应导致桌面壳 OOM。
- **取消支持**：按 `request_id` 注册 `CancellationToken`，`workbench_abort_fetch(request_id)` 立即中止在途请求。

#### 2) 统一 401 透明刷新（覆盖 REST 与 SSE 建连）

当外部 `zen-personal` 重启时，由于监听 `127.0.0.1:0`，其 **端口（`listen_addr`）、`pid` 与 `bootstrap_token` 会同时轮换**。
- `SidecarPool` 提供统一方法 `refresh_external_slot(instance_id, seen_epoch)`（带 per-slot 互斥锁，并发 401 只触发一次重读）：
  - 若槽位当前 `epoch != seen_epoch`，说明已被并发请求刷新，直接复用最新槽位重试；
  - 否则重新调用 `discovery::read_workbench_discovery` 原子更新 `listen_addr`、`pid`、`allowed_origins`、`token` 并递增 `epoch`。
- `workbench_fetch` 与 `workbench_open_sse` 建连首次收到 `401 workbench.unauthenticated` 时，对 `AttachedExternal` 槽位均执行**至多 1 次** `refresh_external_slot` + 重试；若仍为 401 则向上返回 `401 workbench.unauthenticated`。

#### 3) SSE 流命令：`workbench_open_sse` & `workbench_close_sse`

基于 Tauri v2 `tauri::ipc::Channel<SseChannelMessage>`：

```rust
#[derive(Deserialize)]
pub struct WorkbenchOpenSseRequest {
    pub stream_id: String,
    pub instance_id: String,
    pub path: String,                      // 如 "/sessions/<id>/events"
    pub last_event_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SseChannelMessage {
    Open,
    Event { event: serde_json::Value },    // 与 WorkbenchSseEvent 100% 同构
    Error {
        status: u16,
        code: String,
        message: String,
        retryable: bool,
    },
    Closed,
}
```

关键规范：
- **Rust SSE 解析器严格对齐 `packages/sdk/src/sse/parser.ts`**：
  - 跨任意 UTF-8 chunk 边界安全解码；兼容 `\n` 与 `\r\n`；
  - 忽略 `:` 开头注释（如 `:keepalive`），减少无谓 IPC 唤醒；
  - `data:` 仅剥离紧随冒号后的**至多一个**前导空格（`strip_prefix(' ')`），多行 `data:` 用 `\n` 拼接；
  - 畸形 JSON 帧静默跳过，不中断 SSE 流；
  - **显式兼容 `WatchCursorOutOfRange`**：当 JSON body 缺少 `event_type` / `sequence_no` 时，按 `event:` 与 `id:` 行回退归一化为 `{ schema_version: "zen.workbench.events/v1", session_id: "", sequence_no: 0, event_type: "WatchCursorOutOfRange", payload: {}, recorded_at: "" }`。
- **防 `max_sse_connections = 8` 配额泄漏**：
  - `SseRegistry` 同时记录活跃流与短生命周期的 `early_cancelled: HashSet<String>`（解决前端在 `workbench_open_sse` 注册完成前就调用 `workbench_close_sse` 的竞争窗口）。
  - WebView 页面重载/窗口销毁/应用退出时批量取消全部 `stream_id`，立即释放后端 SSE permit。

#### 4) 桌面工作区管理命令：`desktop_*`

| Command | 入参 | 返回值（严格零 Token） | 说明 |
| --- | --- | --- | --- |
| `desktop_bootstrap` | 无 | `DesktopBootstrapPayload { active_workspace, recent_workspaces, sidecar_summary }` | 首次/常规启动自动拉起或复用默认/上次工作区 |
| `desktop_open_workspace` | `{ path: String }` | `WorkspaceReadyPayload` | 打开本机目录，执行 Fail-Closed 校验并接入/拉起 |
| `desktop_switch_workspace` | `{ instance_id: String }` | `WorkspaceReadyPayload` | 切换至已注册工作区，必要时按需拉起并触发 LRU |
| `desktop_list_workspaces` | 无 | `{ active_instance_id, recent_workspaces, sidecar_summary }` | 查询最近工作区及各实例运行状态 |
| `desktop_remove_recent_workspace` | `{ instance_id: String }` | `void` | 移除最近记录（若为非活跃托管实例则优雅回收） |
| `desktop_restart_workspace` | `{ instance_id: String }` | `WorkspaceReadyPayload` | 托管侧崩溃后一键重启（外部实例执行重新探活） |

### 5.3 `packages/sdk` 中的 `TauriIpcTransport` 设计

新增 `packages/sdk/src/transport/tauri.ts`，完整实现 `WorkbenchTransport` 且不引入 `@tauri-apps/api` 硬依赖：

```ts
export type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export interface TauriChannelLike<T> {
  onmessage: ((message: T) => void) | null;
}

export interface TauriIpcTransportOptions {
  invoke: TauriInvokeFn;
  createChannel: <T>() => TauriChannelLike<T>;
  onUnauthorized?: (instanceId: string) => void;
  onInstanceChange?: (prevInstanceId: string | null, nextInstanceId: string | null) => void;
}
```

核心契约与边界细节：
1. **固定属性**：`readonly kind = 'tauri' as const`、`readonly supportsCrossPortInstances = true`。
2. **零 Token 凭证协议**：
   - 仅接受 `baseUrl` 匹配 `^tauri://instance/([A-Za-z0-9_-]{1,64})$`；完全忽略 `bearerToken`。
   - `getCredentials()` 永远返回 `{ baseUrl: 'tauri://instance/' + activeInstanceId, bearerToken: '' }`（未设置时返回 `null`）。
   - `setCredentials(null)` 仅清空活动实例并通知 `onInstanceChange(prevId, null)`（调用方不得据此触发 `desktop_switch_workspace`）。
   - 提供 `markSuperseded()` 方法：工作区切换后标记旧 transport 失效，使其后续不再发出任何 IPC 且不触发旧回调。
3. **`fetchJson` 契约对齐**：
   - 入口先检查 `init?.signal?.aborted`，已中止则立即抛出 `AbortError`，不发 IPC；
   - 注册 `abort` 监听转发 `workbench_abort_fetch(request_id)`，并在 `finally` 中必移除监听防止内存泄漏；
   - 204 / `body === null` 按空对象或 `undefined` 语义与 `BrowserFetchTransport` 对齐；非 2xx 优先按 `zen.workbench.error/v1` 映射 `WorkbenchApiError`，否则映射为 `workbench.unauthenticated` / `workbench.http_error`。
4. **`openEventStream` 必须挂起至流终止（防重连风暴）**：
   - `openEventStream(path, options)` 内部创建并返回一个受控 `Promise<void>`，**绝不在 `invoke('workbench_open_sse', ...)` 返回时就 resolve**！
   - 该 Promise 仅在以下 4 种终态下 resolve（且内部 `settled` 守卫保证至多结算一次，同时在 `finally` 移除 `signal` 监听）：
     1. Channel 收到 `SseChannelMessage::Closed` -> resolve；
     2. Channel 收到 `SseChannelMessage::Error` -> 若未 abort 则回调 `options.onError(apiErr)`，随后 resolve；
     3. `invoke('workbench_open_sse', ...)` 本身 reject -> 若未 abort 则映射 `WorkbenchApiError` 回调 `options.onError`，随后 resolve；
     4. `options.signal` 触发 abort（含在 `invoke` 返回前即已 abort）-> 立即发送 `invoke('workbench_close_sse', { streamId })`（静默吞掉关闭异常），**不触发 `onError`**，直接 resolve。
   - 由此 100% 匹配 `connectSessionEventStream` 的长连 + 退避重连状态机，绝不触发无限重连打爆 `max_sse_connections = 8`。

### 5.4 `packages/ui` 严格 0 行改动集成架构

基于对 `ZenWorkbenchApp.tsx`、`WorkbenchHeader.tsx`、`workbenchStore.ts`、`McpPanel.tsx`、`OpsAndMetricsPanel.tsx`、`MemoryPanel.tsx` 的源码核查，采用以下确定性方案彻底规避跨工作区污染、`ConnectUnlockView` 死胡同与切换竞态，**无需修改 `packages/ui` 任何一行代码**：

1. **外层状态机拦截（彻底屏蔽 `ConnectUnlockView`）**：
   - `DesktopApp` 维护顶层状态 `phase: 'bootstrapping' | 'switching' | 'ready' | 'error'` 与单调递增 `switchEpoch`。
   - 仅当 `phase === 'ready'` 时才挂载 `<ZenWorkbenchApp />`；在 `bootstrapping` / `switching` 渲染 `<DesktopLoadingView />`，在 `error` 渲染 `<DesktopErrorView />`。
   - **零 1 帧闪烁预连接**：在进入 `phase = 'ready'` **之前**，`DesktopApp` 先创建新 `TauriIpcTransport` + `WorkbenchClient` + `AgentInstanceRegistry`，调用 `useWorkbenchStore.getState().initClient(client, registry)` 并 `await useWorkbenchStore.getState().connectWithCredentials(creds)`；确认 `connected === true` 后再切 `phase = 'ready'` 挂载 `<ZenWorkbenchApp key={`${activeId}:${epoch}`} client={client} registry={registry} plugins={[desktopWorkspacePlugin]} />`（**不传 `initialCredentials`**，避免 `ZenWorkbenchApp` 的 `useEffect` 重复发起一次 `connectWithCredentials`）。
   - `DesktopApp` 持续订阅 `useWorkbenchStore((s) => s.connected)`：若运行期间因不可恢复 401 或引擎崩溃导致 `connected` 变为 `false`，立即切 `phase = 'error'` 卸载 `<ZenWorkbenchApp />` 并展示桌面恢复卡片，用户**永远不会看到要求手填 64-hex token 的 `ConnectUnlockView`**。
2. **全量隔离工作区切换（消除面板数据污染与慢请求竞态）**：
   - 无论切换来自 `WorkbenchHeader` 内置 `<select>`（触发 `oldTransport.setCredentials` -> `onInstanceChange(prevId, nextId)`）还是来自 `desktopWorkspacePlugin`（原生打开目录按钮），统一走 `DesktopApp.switchWorkspace(nextId)`：
     1. 递增 `switchEpoch`，调用 `oldTransport.markSuperseded()`（使旧传输层不再发起 IPC、不再回调 store，杜绝旧 `connectWithCredentials` 竞态回写）；
     2. 立即切 `phase = 'switching'` 卸载旧 `<ZenWorkbenchApp />`（其 `useEffect` cleanup 同步调用 `stopEventStream()`）；
     3. 全量重置 `useWorkbenchStore` 全部工作区与会话切片（`connected: false`、`capabilities: null`、`providerStatus: null`、`providerModels: null`、`providerProfiles: null`、`sessions: []`、`activeSessionId: null`、`activeSession: null`、`transcript: []`、`pendingApprovals: []`、`pendingInteraction: null`、`shellRuns: null`、`programRuns: []`、`skillCatalog: []`、`sessionSkills: null`、`streamState: createInitialSessionStreamState()`、`bannerError: null`、`authNotice: null`）；
     4. 调用 `desktop_switch_workspace(nextId)` -> 校验 `epoch === currentEpoch` -> 构造**全新** `TauriIpcTransport` + `WorkbenchClient` -> 预连接成功后以新 `key={`${nextId}:${epoch}`}` 挂载全新 `<ZenWorkbenchApp />`。
   - 新 `client` 引用 + 新 React 子树 `key` 保证 `McpPanel`、`OpsAndMetricsPanel`、`MemoryPanel` 全部重新初始化，零旧工作区数据残留。
3. **`AgentInstanceRegistry` 响应式刷新**：
   - 新增或移除非当前最近工作区时，`DesktopApp` 构造克隆后的新 `AgentInstanceRegistry` 实例并直接调用 `useWorkbenchStore.setState({ registry: cloned })`（不改变已挂载 `<ZenWorkbenchApp />` 的 `registry` prop），既触发 `WorkbenchHeader` 立刻重渲染最新下拉项，又避免触发 `ZenWorkbenchApp` 的 `useEffect` 中断当前 SSE。
4. **Tailwind v4 跨包样式扫描**：
   - `apps/desktop/src/styles.css` 显式声明 `@import "tailwindcss";` 与 `@source "../../../packages/ui/src";`，确保生产构建完整保留 `packages/ui` 所有样式类。

---

## 6. 安全模型与 Tauri v2 最小权限配置

### 6.1 威胁模型与纵深防御矩阵

| 威胁场景 | 潜在风险 | 防护措施 |
| --- | --- | --- |
| WebView XSS / 外部内容窃取凭证 | 获取 `bootstrap_token` 越权调用本机 Agent | 零 Token 暴露 IPC：token 仅存 Rust `Zeroizing<String>`，JS 不可见、不可伪造 `Authorization` 头 |
| 符号链接 / Junction / 超大 `workbench.json` | 任意文件读取、TOCTOU 或桌面壳 OOM | 逐级防软链（Unix `openat` + `O_NOFOLLOW` / Windows `FILE_FLAG_OPEN_REPARSE_POINT`）；`take(16 KiB + 1)` 读入 `Zeroizing<Vec<u8>>` 直接反序列化 |
| 篡改 `workbench.json` 指向非回环主机 | SSRF 与 Token 外泄 | 强制 `SocketAddr::ip().is_loopback()`；`reqwest` 设 `.no_proxy()` + `Policy::none()` + 16 MiB 响应体上限 |
| IPC `path` 路径穿越或 Header 注入 | 逃逸 `/api/workbench/v1` 或覆盖安全头 | 按 `?` 拆分并仅对 path 分段 percent-decode 禁 `.`/`..`/`\`/`\0`；强制剥离并重写 `Authorization`/`Host`/`Origin` |
| 企业 `team_enforced` / `feishu` 配置被绕过 | 违反组织安全策略开放个人控制面 | `profile.rs` 校验真实 `auth.mode == "local_dev_single_user"` 且 `feishu == null`，不满足即 Fail-Closed |
| 桌面壳异常崩溃或误杀外部引擎 | 孤儿进程或中断用户独立 CLI | Windows Job Object（`KILL_ON_JOB_CLOSE`）+ macOS 进程组管理；`AttachedExternal` 严格只读接入永不终止 |

### 6.2 Tauri v2 Capability 与 CSP 约束

- **`src-tauri/capabilities/default.json`**（最小权限清单）：
  - 仅对 `main` 窗口授权：
    - `core:window:allow-show`、`core:window:allow-hide`、`core:window:allow-unminimize`、`core:window:allow-set-focus`
    - `core:event:allow-listen`、`core:event:allow-unlisten`（用于 `desktop://sidecar-status` 等桌面状态事件）
    - `dialog:allow-open`（仅用于原生目录选择器）
    - 应用自定义 `workbench_*` 与 `desktop_*` IPC 命令
  - **严禁**向 WebView 开放 `shell:allow-execute`、`fs:*`、`http:*` 等高危插件权限。
- **WebView CSP（`tauri.conf.json`）**：
  - 生产 `csp`：
    ```text
    default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
    ```
  - 开发 `devCsp`：仅在 `tauri dev` 下额外放行 `http://127.0.0.1:5173` 与 `ws://127.0.0.1:5173`（Vite HMR），生产构建严格收紧。
- **日志脱敏**：`SidecarSlot` 手动实现 `Debug` 隐藏 `token`；日志与 stderr 摘要输出前经正则脱敏（屏蔽 `Bearer ...` 与 64-hex token）。

---

## 7. 异常处理与用户恢复体验

| 错误码 | 触发场景 | 桌面端表现与恢复动作 |
| --- | --- | --- |
| `desktop.team_enforced` | `service.json` 缺 `auth`、`auth.mode != "local_dev_single_user"` 或 `feishu != null` | Fail-Closed 卡片说明原因，提供「切换其他工作区」与「打开新目录」，不修改配置、不启动引擎 |
| `desktop.invalid_service_config` | `service.json` JSON 语法或结构非法 | Fail-Closed 卡片显示文件路径与解析错误，提供「重试」与「切换工作区」 |
| `desktop.local_workbench_disabled` | `service.json` 显式配置 `local_workbench.enabled = false` | Fail-Closed 卡片提示配置路径及开启说明 |
| `desktop.non_loopback_config` | `bind_address` 或 `local_workbench.listen_address` 非回环 | Fail-Closed 拒绝启动，提示改为 `127.0.0.1` 回环地址 |
| `desktop.sidecar_missing` | 安装包内 `zen-personal` 缺失或被误删 | 完整性错误提示，引导重新安装 |
| `desktop.discovery_invalid` / `desktop.discovery_oversized` | `workbench.json` 含软链/Junction、超 16 KiB、非回环或 schema 异常 | 安全拒绝提示（Fail-Closed），不接入 |
| `desktop.sidecar_start_timeout` / `desktop.sidecar_exited` | `zen-personal` 启动超时或异常退出 | 展示可折叠脱敏 stderr 尾日志 +「重试启动」/「切换工作区」 |
| 运行时 `401 workbench.unauthenticated` | 外部进程重启轮换端口与 token | Rust 侧自动 `refresh_external_slot`（同步更新 `listen_addr` + `pid` + `token`）透明重试一次；仍失败时由 `DesktopApp` 切入 `<DesktopErrorView />` 提供一键重连/重启，绝不露出 `ConnectUnlockView` |
| 运行时托管侧崩溃 | 受管子进程运行中退出 | Rust 广播 `desktop://sidecar-status` 事件；界面告警并提供「一键重启工作区引擎」 |

---

## 8. 全链路验证方案

### 8.1 Rust 原生壳单测与集成测试（`cargo test`）

在 `apps/desktop/src-tauri` 下执行 `cargo test`：

| 测试模块 | 核心用例 |
| --- | --- |
| `discovery.rs` 单测 | 1. 合法 `zen.workbench.runtime/v1` 读取与 `Zeroizing<String>`；<br>2. 逐级软链/Junction 拒绝（`.zen-agent`、`runtime`、`workbench.json` 任一级为软链均拒）；<br>3. `16_384` 字节边界通过、`16_385` 字节拒绝；<br>4. 非回环地址与非 64-hex token 拒绝；<br>5. `Debug` 输出断言不含明文 token |
| `profile.rs` 单测 | 1. 默认目录自动创建；<br>2. 缺失 `local_workbench` 时幂等补全含 `allowed_origins: ["tauri://localhost"]` 且保留其余字段；<br>3. `auth.mode = "team_enforced"`、缺失 `auth`、`feishu != null` 均严格 Fail-Closed 且不改原文件；<br>4. 显式 `enabled: false` 与非回环 `bind_address` / `listen_address` 均 Fail-Closed |
| `state.rs` 单测 | 原子读写、最近工作区去重裁剪、损坏文件备份降级 |
| `sidecar.rs` 集成测试（Mock Sidecar） | 1. 双托管 sidecar 并发启动验证均传入 `--bind-address 127.0.0.1:0` 无 `50051` 冲突；<br>2. 外部活跃进程直接 `AttachedExternal` 复用（不重复拉起）；<br>3. `profile_in_use` 竞争时重试发现并无缝转为外部复用；<br>4. 托管上限 `cap = 2`：WS1/WS2/WS3 切换时 Busy-Aware LRU 回收空闲 WS1，活跃/探测超时槽位不误杀；<br>5. 彻底退出：全部 `Managed` 进程终止且残留 `workbench.json` 按 PID 清理，`AttachedExternal` 存活且文件未被触碰 |
| `ipc.rs` & `sse.rs` 集成测试（本地 Mock HTTP/SSE） | 1. `Bearer` 注入及按 `allowed_origins` 条件注入/省略 `Origin`；<br>2. 路径分段消毒：拦截 `/../secret`、`/%2e%2e/x` 与非法 header，**放行** `/sessions/s1/files/search?q=..`；<br>3. 超 16 MiB 响应体截断拒绝；<br>4. 401 刷新同步更新端口+PID+token（同时覆盖 REST 与 SSE 建连及并发去重）；<br>5. SSE 跨 chunk UTF-8、多行 `data:`、`WatchCursorOutOfRange` 归一化、畸形 JSON 跳过、`Last-Event-ID` 透传与 `workbench_close_sse`（含早于注册的取消竞争） |

### 8.2 `packages/sdk` 与 `apps/desktop` Vitest 契约测试

执行全仓 `pnpm check:contract && pnpm typecheck && pnpm test`（确认 `apps/desktop` 纳入 `pnpm -r typecheck` 与 `pnpm -r test`）：

1. **`packages/sdk/tests/tauri_transport.test.ts`**：
   - `kind === 'tauri'`、`supportsCrossPortInstances === true`；
   - 零 Token 不变量：`getCredentials()` 永远返回 `bearerToken: ''`、`invoke` 参数无明文 token、拒绝非 `tauri://instance/<id>` URI；
   - `setCredentials(null)` 行为、`markSuperseded()` 阻断旧实例竞态回写；
   - `fetchJson` 47 ops 兼容、入口已 abort 短路、listener 清理、204 空体及 `zen.workbench.error/v1` 映射；
   - `openEventStream` 与 `connectSessionEventStream` 联测：流存活期间 Promise 保持 pending 不触发重连风暴、`AbortSignal` 触发 `workbench_close_sse` 后静默 resolve。
2. **`apps/desktop/tests/desktop_app.test.tsx`**：
   - 启动预连接完成后挂载 `<ZenWorkbenchApp />`，断言全程零渲染 `ConnectUnlockView`；
   - 连续切换工作区 A -> B -> C，验证 `McpPanel`、`OpsAndMetricsPanel`、`MemoryPanel` 零旧工作区数据残留，且慢请求不覆盖新工作区；
   - 运行中 401 / 启动失败切入 `<DesktopErrorView />`，不露出 `ConnectUnlockView`；
   - 增删最近工作区时 `WorkbenchHeader` 下拉列表即时刷新且不中断当前 SSE。

### 8.3 Windows 与 macOS 真实打包冒烟验收标准

在干净的 Windows（x64）与 macOS（Apple Silicon，可选加测 Intel）机器/虚拟机（无 Rust/Node 工具链、无预置 `~/ZenWorkspace`）上执行真实安装包验收，11 项全部通过方可视为验收完成：

| 验收项 | 操作步骤 | 预期通过标准 |
| --- | --- | --- |
| 1. 产物 Staging 与双平台构建 | `stage-sidecar.mjs --verify` + `tauri build` | Windows 产出 NSIS `.exe` + WiX `.msi`；macOS 产出 `.dmg` + `.app`（且 `codesign --verify --deep --strict` 通过）；不含模型权重 |
| 2. 零门槛首次启动 | 安装并双击启动桌面端 | 自动创建 `~/ZenWorkspace` 并直进主界面，无 `ConnectUnlockView` 闪烁；对话流式输出与全部面板正常 |
| 3. 零 Token 暴露 & 零 CSP 违例 | 开发/验收构建检查 WebView DevTools Console 与内存/存储 | `localStorage`、`sessionStorage`、Zustand、DOM 及 IPC 参数中零 `bootstrap_token` 明文；Console 零 CSP Violation |
| 4. 单实例与 Dock 唤醒 | 最小化到托盘后再次双击图标（及 macOS 点击 Dock 图标） | 不产生第二个实例，原主窗口立即取消最小化并前置聚焦 |
| 5. 多工作区并行与 LRU 上限 | 依次打开目录 B、目录 C 并在 A/B/C 间切换 | 无 `50051` 端口冲突；右侧 MCP/Ops/Memory 零旧数据残留；托管 `zen-personal` 进程数始终 `<= 2` |
| 6. 外部进程复用与不误杀 | 终端手动对目录 X 启动 `zen-personal`（仅 `static_dir`），桌面端打开目录 X 后再彻底退出 | 桌面端直接复用且无 403 Origin 报错；桌面端退出后外部 `zen-personal` 仍存活 |
| 7. 关窗最小化与后台任务保护 | 发起 30s 异步 Shell 命令后关闭主窗口，10s 后从托盘恢复 | 主窗口隐藏至托盘，异步 Shell 持续运行，恢复后 Live Multi-Handle Strip 与 Artifact 完整 |
| 8. 彻底退出零孤儿进程 | 点击托盘「彻底退出 Zen Workbench」 | 桌面壳与全部托管 `zen-personal` 退出，系统进程列表确认零托管残留 |
| 9. Windows 强杀后冷启动恢复 | 任务管理器强杀桌面进程后重新启动 | Job Object 已回收旧受管子进程，新启动自动忽略/替换残留脏 `workbench.json` 并正常进入主界面 |
| 10. Fail-Closed 校验 | 打开含 `auth.mode = "team_enforced"`、`feishu != null` 或损坏 JSON 的工作区 | 展示 Fail-Closed 提示，未修改 `service.json`，未拉起 sidecar |
| 11. 系统代理抗干扰 | 开启本机 HTTP 代理（如 `127.0.0.1:7890`）后操作工作台 | REST 与 SSE 直连回环不受代理影响 |

---

## 9. 实施里程碑规划（确认后执行）

| 阶段 | 交付内容 | 退出准入标准 |
| --- | --- | --- |
| **M1：SDK 传输层与 Staging 工具** | `packages/sdk/src/transport/tauri.ts`、`tauri_transport.test.ts`、`scripts/stage-sidecar.mjs` | SDK Vitest 全绿、`stage-sidecar.mjs` 本地与 `--verify` 模式验证通过 |
| **M2：Tauri v2 Rust 核心壳** | `apps/desktop/src-tauri`（`discovery`、`profile`、`state`、`sidecar`、`sse`、`ipc`、`tray`、`capabilities`、`tauri.conf.json`） | `cargo check` / `cargo test` 全绿（含双实例无 `50051` 冲突与 mock sidecar 集成测试） |
| **M3：桌面前端薄壳与 0 改动 UI 接入** | `apps/desktop/src`（`DesktopApp`、`workspacePlugin`、`DesktopLoadingView`、`DesktopErrorView`）与 `desktop_app.test.tsx` | `pnpm check:contract && pnpm typecheck && pnpm test` 全绿，`packages/ui` diff 为 0 行 |
| **M4：双平台真实打包与冒烟验收** | Windows（NSIS + MSI）与 macOS（DMG + APP）打包配置、图标与 11 项真实环境冒烟验收 | §8.3 全部 11 项验收标准通过 |

> **后续可选的 `zen-agent` 小增强（均不阻塞 v1 落地）**：
> 1. `zen-personal init-profile --enable-local-workbench`：一步生成含 `local_workbench` 的 `service.json`；
> 2. 父进程 stdin EOF 监控：提升 Windows 无控制台优雅 drain 与 macOS `SIGKILL` 场景的零孤儿保障；
> 3. `identity.rs` / `onnx.rs` 支持 macOS `.dylib` 与受信任只读资源目录加载：用于未来版本开箱启用跨平台本地语义检索。
