# Zen Workbench 桌面端（Tauri v2）正式设计文档

- **文档版本**：v1.0
- **日期**：2026-12-30
- **状态**：待评审确认（Pending Confirmation）
- **适用基线**：
  - 前端仓库：`zen-workbench`（`master` @ `3b3b6b4`，`contracts/workbench-v1.openapi.json` v0.34.0，45 paths / 47 operations）
  - 后端基线：`zen-agent` @ `v0.34.0`（`zen-personal` 纯 Rust 二进制，默认开启 `local-embeddings`，底层 `ort` 使用 `load-dynamic`）
- **首发平台**：Windows（NSIS `.exe` + WiX `.msi`）、macOS（`.dmg` + `.app`）

---

## 1. 背景、目标与不可违背红线

### 1.1 当前仓库基线核查结论

对当前 `zen-workbench` 仓库的核查确认以下既成事实，桌面端架构直接建立在现有契约与抽象之上：

| 模块 | 当前现状 | 桌面端复用方式 |
| --- | --- | --- |
| `contracts/workbench-v1.openapi.json` | OpenAPI 3.1.0，v0.34.0，`zen.workbench/v1`，45 paths / 47 ops，由 `scripts/check-contract.mjs` 做 SHA-256 与红线校验 | 桌面端 REST + SSE 全量遵循同一契约，零契约分叉 |
| `packages/sdk`（`@zen-agent/workbench-sdk`） | 已定义 `WorkbenchTransportKind = 'browser-same-origin' \| 'browser-cors' \| 'tauri'`、`WorkbenchTransport`、`WorkbenchClient`（47 ops）、`AgentInstanceRegistry`、SSE 解析器与重连状态机 `connectSessionEventStream` | 新增 `TauriIpcTransport`（`kind = 'tauri'`，`supportsCrossPortInstances = true`），不破坏现有 `BrowserFetchTransport` |
| `packages/ui`（`@zen-agent/workbench-ui`） | 提供 `<ZenWorkbenchApp />`、`WorkbenchHeader`（根据 `transport.supportsCrossPortInstances` 自动展示基于 `AgentInstanceRegistry` 的实例切换器）、`WorkbenchHostPlugin`（`headerActions` / `navItems` / `inspectorTabs`）与 `useWorkbenchStore` | **零业务代码改动复用 `<ZenWorkbenchApp />`**；通过 `WorkbenchHostPlugin.headerActions` 挂载原生打开目录与引擎状态控件 |
| `apps/web`（`@zen-agent/workbench-web`） | Vite 6 + React 19 + Tailwind CSS v4 独立静态 SPA，面向 `zen-personal [local_workbench].static_dir` | 保持纯静态 Web 构建不变，零 Tauri 依赖污染 |

### 1.2 架构目标

1. **零门槛一键启动**：用户双击安装包完成安装并启动桌面端后，自动初始化默认工作区（如 `~/ZenWorkspace`）并直接进入工作台主界面，无需手工启动 CLI、无需复制粘贴 64 位十六进制 `bootstrap_token`。
2. **多工作区按需托管**：支持随时打开/切换本机任意目录，后台按工作区维度管理 `zen-personal` sidecar，智能复用外部已运行进程，并对桌面壳托管进程实施上限控制与 LRU 优雅回收。
3. **零 Token 暴露通信**：`bootstrap_token` 全生命周期驻留于 Rust 壳受保护内存中（`Zeroizing<String>`），绝不进入 WebView JS、DOM 或任何前端存储。
4. **后台任务保护与零孤儿进程**：关闭主窗口默认最小化到系统托盘，保护运行中的异步 Shell / Subagent 任务；托盘「彻底退出」优雅终止全部托管子进程，确保零孤儿进程残留且不误杀外部独立启动的 `zen-personal`。

### 1.3 不可违背红线（Hard Constraints）

1. **`zen-agent` 纯 Rust 零前端依赖红线**：`zen-agent` 仓库不引入任何 Tauri 或前端依赖，桌面端尽量零改动后端；仅预留可选的 `zen-personal init-profile --enable-local-workbench` 增强，初期由桌面壳幂等补全 `<profile>/service.json` 的 `local_workbench` 配置块。
2. **零 Token 暴露红线**：`bootstrap_token` 严禁通过 Tauri Command 返回值、Event、Channel、URL、错误消息或日志泄露给 WebView 或磁盘日志。
3. **`packages/ui` 零改动红线**：`apps/desktop` 不修改 `packages/ui` 现有组件代码，完全通过 `WorkbenchTransport`、`AgentInstanceRegistry`、`useWorkbenchStore` 与 `WorkbenchHostPlugin` 完成集成。
4. **Fail-Closed 安全红线**：遇到 `team_enforced`、非法 `service.json`、非回环监听地址、符号链接或超限（> 16 KiB）的 `workbench.json` 时，必须 fail-closed 拒绝启动或接入并向用户明确提示，严禁静默绕过或覆盖用户配置。
5. **不打包模型权重红线**：仅打包对应平台的 `zen-personal` 二进制与 `onnxruntime` 动态库；embedding 模型权重文件不打入安装包，沿用 `zen-personal` 按需初始化机制。

---

## 2. 整体架构与 Monorepo 拓扑

### 2.1 分层架构总览

```mermaid
flowchart TB
    subgraph WebView["apps/desktop WebView (React 19 + Vite 6)"]
        DesktopApp["DesktopApp 薄壳 + desktopWorkspacePlugin"]
        ZenUI["packages/ui: ZenWorkbenchApp (零改动复用)"]
        Registry["packages/sdk: AgentInstanceRegistry (仅存 instanceId, 无 token)"]
        TauriTransport["packages/sdk: TauriIpcTransport (kind='tauri', crossPort=true)"]
        DesktopApp --> ZenUI
        DesktopApp --> Registry
        ZenUI --> TauriTransport
    end

    subgraph TauriRust["apps/desktop/src-tauri (Rust 原生壳)"]
        IPC["IPC Commands + Tauri v2 Channel (workbench_fetch / open_sse / close_sse)"]
        Tray["System Tray + Single Instance + Close-to-Tray"]
        ProfileMgr["Profile Bootstrap & Fail-Closed Validator"]
        Discovery["Hardened workbench.json Reader (No-Symlink, <=16KiB, Zeroizing Token)"]
        Pool["SidecarPool (Managed Cap=2 LRU + AttachedExternal Reuse)"]
        StateStore["desktop-state.json (原子持久化)"]
        IPC --> Pool
        Tray --> Pool
        Pool --> ProfileMgr
        Pool --> Discovery
        Pool --> StateStore
    end

    subgraph LocalLoopback["本机回环进程 (127.0.0.1:0)"]
        ManagedA["zen-personal (Managed #1)\nENV: ORT_DYLIB_PATH -> bundled ORT"]
        ManagedB["zen-personal (Managed #2)\nENV: ORT_DYLIB_PATH -> bundled ORT"]
        ExternalC["zen-personal (AttachedExternal)\n外部已启动, 退出不误杀"]
    end

    TauriTransport -- "Tauri invoke / Channel\n(仅传 instance_id, 零 token)" --> IPC
    IPC -- "reqwest (no_proxy, no_redirect)\n注入 Bearer + Origin: tauri://localhost" --> ManagedA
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
│   └── stage-sidecar.mjs                                      # [新增] sidecar + ORT 动态库拉取与 SHA256 校验脚本
├── packages/
│   ├── sdk/
│   │   ├── src/transport/
│   │   │   ├── types.ts                                       # 既有 WorkbenchTransport 契约（不变）
│   │   │   ├── browser.ts                                     # 既有 BrowserFetchTransport（不变）
│   │   │   ├── tauri.ts                                       # [新增] TauriIpcTransport（零 @tauri-apps/api 硬依赖）
│   │   │   └── index.ts                                       # 导出 TauriIpcTransport
│   │   └── tests/
│   │       └── tauri_transport.test.ts                        # [新增] TauriIpcTransport Vitest 契约测试
│   └── ui/                                                    # [零改动] 完全复用
├── apps/
│   ├── web/                                                   # [不变] 纯静态 Web 入口
│   └── desktop/                                               # [新增] @zen-agent/workbench-desktop
│       ├── package.json
│       ├── index.html
│       ├── tsconfig.json
│       ├── vite.config.ts
│       ├── src/
│       │   ├── main.tsx                                       # 挂载 DesktopApp，注入 @tauri-apps/api 适配器
│       │   ├── DesktopApp.tsx                                 # 启动引导、错误态、工作区切换协调器
│       │   ├── styles.css                                     # 引入 Tailwind v4 + packages/ui 扫描源
│       │   └── desktop/
│       │       ├── bridge.ts                                  # Tauri desktop_* 命令与事件类型封装
│       │       ├── workspacePlugin.tsx                        # WorkbenchHostPlugin (Open Folder + Engine 状态)
│       │       └── DesktopErrorView.tsx                       # Fail-Closed / 启动失败诊断与恢复页面
│       └── src-tauri/
│           ├── Cargo.toml
│           ├── build.rs
│           ├── tauri.conf.json
│           ├── capabilities/
│           │   └── default.json                               # Tauri v2 最小权限 Capability 清单
│           ├── icons/                                         # Windows .ico / macOS .icns / Tray 图标
│           ├── binaries/                                      # [.gitignore] stage-sidecar 产出的 zen-personal-<triple>
│           ├── resources/
│           │   └── ort/                                       # [.gitignore] stage-sidecar 产出的 onnxruntime 动态库
│           └── src/
│               ├── main.rs
│               ├── lib.rs                                     # Tauri Builder 组装、单实例/托盘/退出钩子
│               ├── error.rs                                   # 强类型 DesktopError（结构化 error_code + 脱敏）
│               ├── state.rs                                   # desktop-state.json 原子读写与最近工作区管理
│               ├── profile.rs                                 # 默认工作区创建、init-profile、service.json 幂等补全与校验
│               ├── discovery.rs                               # 防符号链接 / <=16KiB / 回环校验的 workbench.json 读取器
│               ├── sidecar.rs                                 # SidecarPool（托管上限=2 LRU、外部复用、零孤儿清理）
│               ├── sse.rs                                     # Rust SSE 帧解析器、SseRegistry 与 CancellationToken 管理
│               ├── ipc.rs                                     # workbench_* 与 desktop_* Tauri Commands
│               └── tray.rs                                    # 系统托盘菜单、最小化到托盘与「彻底退出」
└── .gitignore                                                 # 忽略 binaries/、resources/ort/、src-tauri/target/
```

---

## 3. 后端基线、ONNX Runtime 打包与产物 Staging 方案

### 3.1 `zen-agent` v0.34.0 后端能力对接

1. **Origin 与回环安全模型**：
   - `zen-agent` v0.34.0 已原生放行 `tauri://` 与 `app://` Origin，并校验回环监听/对端地址、精确 `Host` 头与 `Authorization: Bearer <token>`。
   - 由于桌面端所有 API/SSE 请求均由 **Rust 原生壳**使用 `reqwest::Client` 直连 `http://127.0.0.1:<port>/api/workbench/v1/...`，Rust 层统一注入 `Origin: tauri://localhost`（同时兼容 Windows WebView2 与 macOS WKWebView，不受平台 WebView 自定义协议差异影响）。
   - `reqwest::ClientBuilder` 必须显式配置：
     - `.no_proxy()`：防止用户本机系统代理 / VPN / 企业代理劫持 `127.0.0.1` 回环请求。
     - `.redirect(reqwest::redirect::Policy::none())`：禁止任何 HTTP 重定向，防止 SSRF 或 Token 随 30x 泄露。
2. **动态回环端口与发现文件**：
   - 桌面壳拉起 `zen-personal` 时确保 `local_workbench` 监听 `127.0.0.1:0`（OS 分配临时空闲端口），避免多工作区或多应用端口冲突。
   - 后端就绪后原子写入 `<profile>/runtime/workbench.json`，包含监听地址、64 位十六进制 `bootstrap_token`、进程 `pid`、`workspace_id` 等发现信息。
3. **零后端改动与可选增强**：
   - 初期桌面壳直接兼容现有 `zen-personal v0.34.0`（调用现有 profile 初始化命令后，由 `profile.rs` 幂等补全 `<profile>/service.json` 的 `local_workbench` 块）。
   - 预留可选增强探测：若未来 `zen-personal` 新增 `init-profile --enable-local-workbench`，桌面壳优先使用该子命令参数；若返回参数不支持或仍缺少配置块，自动回退到幂等 JSON 补全逻辑。

### 3.2 `externalBin` 与 `onnxruntime` 动态库打包

`zen-personal` 默认启用 `local-embeddings`，底层 `ort` crate 使用 `load-dynamic` 在运行时按 `ORT_DYLIB_PATH` 动态加载 ONNX Runtime：

| 目标平台 | Tauri Target Triple | `externalBin` 文件名 | `bundle.resources` 路径 | 运行时注入环境变量 |
| --- | --- | --- | --- | --- |
| Windows x64 | `x86_64-pc-windows-msvc` | `binaries/zen-personal-x86_64-pc-windows-msvc.exe` | `resources/ort/onnxruntime.dll`（及同目录 `onnxruntime_providers_shared.dll`，如存在） | `ORT_DYLIB_PATH=<ResourceDir>\resources\ort\onnxruntime.dll` |
| Windows ARM64（可选扩展） | `aarch64-pc-windows-msvc` | `binaries/zen-personal-aarch64-pc-windows-msvc.exe` | `resources/ort/onnxruntime.dll` | `ORT_DYLIB_PATH=<ResourceDir>\resources\ort\onnxruntime.dll` |
| macOS Apple Silicon | `aarch64-apple-darwin` | `binaries/zen-personal-aarch64-apple-darwin` | `resources/ort/libonnxruntime.dylib` | `ORT_DYLIB_PATH=<ResourceDir>/resources/ort/libonnxruntime.dylib` |
| macOS Intel | `x86_64-apple-darwin` | `binaries/zen-personal-x86_64-apple-darwin` | `resources/ort/libonnxruntime.dylib` | `ORT_DYLIB_PATH=<ResourceDir>/resources/ort/libonnxruntime.dylib` |

关键打包细节：
- **安装包形态**：
  - Windows：`tauri.conf.json` 配置 `bundle.targets: ["nsis", "msi"]`，产出 NSIS `.exe` 与 WiX `.msi`。
  - macOS：配置 `bundle.targets: ["dmg", "app"]`，产出 `.dmg` 与 `.app`。
- **macOS 签名与动态库规范化**：
  - Staging 阶段必须将带版本号的 `libonnxruntime.<ver>.dylib` 实体复制为 `libonnxruntime.dylib`（不使用悬空软链），并确保签名流程覆盖 `Contents/MacOS/zen-personal` 与 `Contents/Resources/resources/ort/libonnxruntime.dylib`，避免 macOS Gatekeeper / Hardened Runtime 加载动态库失败。
- **Embedding 模型权重不打入安装包**：
  - 不打包任何 `.onnx` 模型权重或 tokenizer 大文件，保持安装包体积精简；`zen-personal` 在用户实际使用本地语义检索时按既有机制按需初始化缓存。
- **启动前动态库完整性检查**：
  - 桌面壳每次拉起托管 sidecar 前通过 `app.path().resolve("resources/ort/<libname>", BaseDirectory::Resource)` 解析绝对路径，校验文件存在且为普通文件；若缺失则 fail-closed 报错 `desktop.ort_dylib_missing`，不放任子进程在运行时静默崩溃。

### 3.3 `scripts/stage-sidecar.mjs` 解耦 Staging 脚本设计

为彻底解耦 `zen-workbench` 与 `zen-agent` 的构建仓库依赖，新增跨平台 Node.js 脚本 `scripts/stage-sidecar.mjs`（仅使用 Node 内置模块 `node:fs`、`node:crypto`、`node:path`、`node:child_process`、`fetch`）：

1. **支持两种产物来源**：
   - **本地模式（开发联调）**：
     ```bash
     node scripts/stage-sidecar.mjs \
       --source local \
       --zen-agent-dir ../zen-agent \
       --ort-lib /path/to/onnxruntime.dll \
       [--target x86_64-pc-windows-msvc]
     ```
     自动定位 `<zen-agent-dir>/target/release/zen-personal[.exe]`（或通过 `--bin` 显式指定）与对应 ORT 动态库，计算 SHA-256 并复制到 `apps/desktop/src-tauri/binaries/` 与 `apps/desktop/src-tauri/resources/ort/`。
   - **GitHub Release 模式（CI 与标准构建）**：
     ```bash
     node scripts/stage-sidecar.mjs \
       --source release \
       --repo <owner>/zen-agent \
       --version v0.34.0 \
       --target aarch64-apple-darwin \
       [--checksums-file /path/to/SHA256SUMS.txt]
     ```
     从对应 Release 拉取 `zen-personal` 与配套 ORT 产物及 `SHA256SUMS.txt`（支持通过环境变量 `ZEN_AGENT_RELEASE_TOKEN` 访问私有仓库），**先校验 SHA-256 再解压/落盘**；任何校验不匹配立即失败退出并清理临时文件。
2. **校验模式（`--verify`）**：
   - 供 `tauri build` 前置钩子与 CI 检查已 staged 产物是否与 `.staged-manifest.json` 记录的 `version`、`target`、`binary_sha256`、`ort_sha256` 一致，防止误打包过期或错误架构的二进制。
3. **Git 卫生**：
   - `apps/desktop/src-tauri/binaries/` 与 `apps/desktop/src-tauri/resources/ort/` 加入 `.gitignore`，严禁将大体积二进制提交进 Git 仓库。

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
    participant UI as WebView (ZenWorkbenchApp)

    User->>OS: 双击启动 Zen Workbench
    OS->>Rust: single-instance 校验（若已有实例则唤醒旧窗口并退出新进程）
    Rust->>State: 加载 desktop-state.json
    alt 首次启动或上次目录不存在
        Rust->>Rust: 自动创建默认工作区 ~/ZenWorkspace
    end
    UI->>Rust: invoke("desktop_bootstrap")
    Rust->>Pool: ensure_workspace(target_dir)
    Pool->>Pool: 校验 service.json（team_enforced / 非法配置则 Fail-Closed）
    alt 已有外部活跃 zen-personal (workbench.json PID 存活且探活 200)
        Pool-->>Rust: 返回 AttachedExternal WorkspaceHandle（无 token）
    else 需桌面壳托管启动
        Pool->>Pool: 检查 Managed 上限=2（必要时 LRU 优雅回收空闲实例）
        Pool->>Sidecar: spawn(ORT_DYLIB_PATH, listen=127.0.0.1:0)
        Sidecar-->>Pool: 原子写入 <profile>/runtime/workbench.json
        Pool->>Pool: 安全读取 workbench.json（防软链/<=16KiB/Zeroizing<String>）
        Pool-->>Rust: 返回 Managed WorkspaceHandle（无 token）
    end
    Rust->>State: 原子更新 last_workspace_path 与 recent_workspaces
    Rust-->>UI: BootstrapResult { activeWorkspace, recentWorkspaces }
    UI->>UI: 注册 AgentInstanceRegistry + 自动 connectWithCredentials(tauri://instance/<id>)
    UI-->>User: 直接进入主界面（跳过 ConnectUnlockView）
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

设计要点：
- **原子写入**：先写同目录临时文件 `.desktop-state.json.tmp.<pid>`，`sync_all()` 后原子替换目标文件，防止异常断电损坏状态文件。
- **确定性 `instance_id`**：对规范化（canonicalize + 去除尾斜杠；Windows 统一大小写规范化）后的工作区路径做 SHA-256，取前 16 位十六进制并加前缀 `ws_`，保证同一目录跨重启拥有稳定 `instance_id`，且不包含原始路径中的特殊字符。
- **最近工作区上限**：默认保留最近 12 个工作区，支持用户从列表移除（仅移除记录，不删除磁盘目录）。
- **状态损坏容错**：若 `desktop-state.json` 损坏，备份为 `.corrupt.<timestamp>` 并回退至默认配置（自动打开 `~/ZenWorkspace`），不阻断启动。

### 4.3 Profile 初始化与 Fail-Closed 配置校验（`profile.rs`）

针对任意打开的目标工作区目录 `<ws_dir>`，桌面壳按以下确定性规则定位/初始化 `<profile>` 并执行 fail-closed 校验：

1. **目录合法性检查**：
   - `<ws_dir>` 必须存在且为目录（默认工作区 `~/ZenWorkspace` 不存在时自动 `create_dir_all`）。
2. **Profile 目录定位与 `service.json` 检查**：
   - 遵循 `zen-personal` 的工作区 profile 约定定位 `<profile>` 与 `<profile>/service.json`（优先检测目标工作区既有 profile；若工作区尚未初始化 profile，则执行初始化）。
   - **首次初始化**：优先尝试执行 `zen-personal init-profile --enable-local-workbench`（预留未来增强）；若当前二进制不支持该标志，则执行现有 `zen-personal init-profile` 后，由桌面壳对 `service.json` 幂等补全 `local_workbench` 块：
     ```json
     "local_workbench": {
       "enabled": true,
       "listen_address": "127.0.0.1:0"
     }
     ```
   - **既有 `service.json` 严格校验（Fail-Closed）**：
     | 检查项 | 判定条件 | 处理策略 |
     | --- | --- | --- |
     | JSON 语法 | 解析失败或根节点非 JSON Object | **Fail-Closed**（`desktop.invalid_service_config`），绝不覆盖原文件 |
     | 团队强制策略 | `team_enforced == true` 或 `edition == "team"` | **Fail-Closed**（`desktop.team_enforced`），禁止启动/接入本地工作台 |
     | 显式禁用工作台 | `local_workbench.enabled == false` | **Fail-Closed**（`desktop.local_workbench_disabled`），尊重用户显式禁用，提示配置位置 |
     | 非回环监听地址 | `local_workbench.listen_address` 非 `127.0.0.1:<port>` 且非 `[::1]:<port>` | **Fail-Closed**（`desktop.non_loopback_config`），拒绝非回环配置 |
     | 缺少 `local_workbench` 块 | `service.json` 合法且未配置 `local_workbench`（或未设置 `enabled`） | 保留全部其他字段不变，原子幂等补全 `local_workbench: { enabled: true, listen_address: "127.0.0.1:0" }` |

### 4.4 `SidecarPool`：外部复用、LRU 托管上限（默认 2）与零孤儿退出

#### 状态与数据结构

```rust
pub enum SidecarOwnership {
    /// 由桌面壳拉起并全权托管生命周期
    Managed(ManagedChildHandle),
    /// 外部独立启动的活跃 zen-personal，仅只读接入，绝不终止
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
    pub listen_addr: SocketAddr,      // 严格校验 listen_addr.ip().is_loopback()
    pub workspace_id: String,         // 来自 capabilities / workbench.json
    pub pid: u32,
    token: Zeroizing<String>,         // 私有字段，仅 rust ipc 模块受控读取，Debug 强制脱敏
    pub last_used_at: Instant,
    pub active_sse_streams: usize,
    pub lifecycle: SlotLifecycle,
}
```

#### 并发幂等与外部进程复用流程

1. **Per-Workspace Singleflight 锁**：同一 `instance_id` 的并发 `ensure_workspace` 请求共享同一初始化互斥锁，防止双击或并发请求拉起两个重复 sidecar。
2. **已入池槽位复查**：若池中已有该 `instance_id` 且处于 `Ready`，执行轻量存活检查（`Managed` 检查 `try_wait()` 为 `None`；`AttachedExternal` 检查 PID 存活），存活则更新 `last_used_at` 并直接复用；若已退出则清理旧槽位进入重建流程。
3. **外部活跃进程探测（优先复用）**：
   - 调用 `discovery::read_workbench_discovery(&profile_dir)` 安全读取 `<profile>/runtime/workbench.json`。
   - 若文件合法且：
     1. `pid` 在操作系统中存活；
     2. 使用读出的 `token` 向 `http://<loopback>/api/workbench/v1/capabilities`（带 `Origin: tauri://localhost`）探活返回 HTTP 200 且 `schema_version == "zen.workbench/v1"`；
   - 则以 `SidecarOwnership::AttachedExternal` 接入 `SidecarPool`！
   - **重要不变量**：`AttachedExternal` 实例**不计入** `max_managed_sidecars = 2` 上限，且在 LRU 回收、切换工作区、应用「彻底退出」时**永不发送终止信号**。
4. **受管 Sidecar 拉起与就绪轮询**：
   - 启动前先检查当前 `Managed` 槽位数量；若达到上限（默认 `2`），执行 **LRU 空闲优雅回收**（见下文）。
   - 解析 `ORT_DYLIB_PATH` 并拉起 bundled `zen-personal` sidecar（Windows 配置 `CREATE_NO_WINDOW` 避免闪烁黑框，并立即绑定 Win32 Job Object；macOS 创建独立进程组 `setsid`/`setpgid`）。
   - 捕获子进程 `stderr` 到有界环形缓冲区（例如最近 8 KiB，脱敏过滤），用于启动失败诊断。
   - 以 100ms 间隔轮询 `<profile>/runtime/workbench.json`（总超时 15s）：
     - 若子进程提前退出 -> 立即中止轮询，返回 `desktop.sidecar_exited` + 脱敏 stderr 摘要；
     - 读到 `pid == child.id()`（或其子进程树匹配）的新鲜 `workbench.json` 且 `/capabilities` 探活返回 200 -> 置为 `Ready`。

#### LRU 空闲优雅回收策略（默认上限 2）

由于每个启用 `local-embeddings` 的 `zen-personal` 进程在加载 ONNX 模型后会占用可观内存，默认将桌面壳拉起的活跃 `Managed` sidecar 数量限制为 **2 个**（可通过 `desktop-state.json` 在 `[1, 4]` 区间调整）：

1. **淘汰候选选择**：在所有非当前激活的 `Managed` 槽位中，按 `last_used_at` 升序排列。
2. **任务安全优先（Busy-Aware LRU）**：
   - 淘汰候选前，查询其 `active_sse_streams == 0` 且快速检查 `GET /sessions` / 活跃 shell handle 状态（超时 500ms），确认无正在运行的异步 Shell 或进行中的 Turn。
   - 优先淘汰完全空闲的最久未用（LRU）`Managed` 槽位；
   - 若所有非当前 `Managed` 槽位均有运行中的异步任务：
     - 不静默强杀正在执行中的任务；允许临时软超额 +1（标记 `pending_eviction = true`）并在托盘/顶栏状态提示，待该槽位任务完成后由后台回收器自动优雅回收；若超过硬上限（`max + 2`），则向用户弹窗确认后再停止指定工作区引擎。
3. **被回收工作区的无缝恢复**：
   - 回收仅关闭 `zen-personal` 进程并移除 `SidecarPool` 活跃槽位，工作区仍保留在 `recent_workspaces` 与 `AgentInstanceRegistry` 中；用户再次切回该工作区时，`SidecarPool::ensure_workspace` 自动按需冷启动。

#### 系统托盘、关窗最小化与零孤儿彻底退出

```mermaid
stateDiagram-v2
    [*] --> RunningVisible: 双击启动 / 托盘唤醒
    RunningVisible --> MinimizedToTray: 点击窗口关闭 (close_to_tray=true)\nprevent_close() + window.hide()
    MinimizedToTray --> RunningVisible: 点击托盘图标 / 菜单「显示主窗口」\n或二次启动触发 single-instance
    RunningVisible --> ShuttingDown: 托盘「彻底退出」 / Cmd+Q / OS 关机
    MinimizedToTray --> ShuttingDown: 托盘「彻底退出」 / OS 关机
    ShuttingDown --> [*]: 1. 取消全部 SSE\n2. 仅优雅终止 Managed 子进程(5s->强杀)\n3. 跳过 AttachedExternal\n4. Zeroize tokens + 保存 state
```

零孤儿进程（Zero-Orphan）跨平台保障机制：
- **Windows**：
  - 桌面壳启动时创建 Win32 **Job Object**，设置 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`。
  - 每个 `Managed` sidecar 启动后立即 `AssignProcessToJobObject`。
  - 正常退出时先向子进程发送优雅关闭信号并等待最多 5 秒，超时调用 `TerminateProcess`；即便桌面壳自身崩溃或被任务管理器强杀，OS 内核在进程句柄关闭时自动回收 Job Object 内全部 `Managed` 子进程及其派生进程，保证零孤儿残留。
- **macOS**：
  - 每个 `Managed` sidecar 通过 `pre_exec` 置于独立进程组（`setpgid(0, 0)`）。
  - 优雅退出时发送 `SIGTERM` 至对应进程组（`killpg`），等待最多 5 秒，超时升级为 `SIGKILL`；同时 `zen-personal` 侧可通过父进程管道 EOF 监控（可选 stdin pipe 保活）感知桌面壳异常崩溃并自行退出，彻底杜绝孤儿进程。
- **托盘菜单项**：
  - `打开 Zen Workbench`（置顶并聚焦主窗口）
  - `打开文件夹...`（触发目录选择器并切换工作区）
  - `最近工作区`（子菜单，快速切换，标注运行状态）
  - 状态只读行：`托管引擎：X/2 · 外部接入：Y`
  - 分隔线
  - `彻底退出 Zen Workbench`（执行完整优雅退出流程）

---

## 5. 零 Token 暴露 IPC 传输与 `packages/ui` 零改动集成

### 5.1 安全读取 `workbench.json`（`discovery.rs`）

Rust 壳读取 `<profile>/runtime/workbench.json` 必须满足以下防篡改与防 DoS 硬要求：

1. **防符号链接（No-Symlink）**：
   - 校验 `<profile>/runtime` 目录与 `workbench.json` 文件本身均非符号链接/重解析点。
   - Unix：使用 `OpenOptions::custom_flags(libc::O_NOFOLLOW)` 打开文件，随后检查 `file.metadata()?.file_type().is_file()`；可选检查权限位（若 group/other 可读写则记录安全告警）。
   - Windows：使用 `FILE_FLAG_OPEN_REPARSE_POINT` 打开并校验 `FILE_ATTRIBUTE_REPARSE_POINT` 未置位，确保非 Symlink/Junction 且为常规文件。
2. **16 KiB 硬上限**：
   - 使用 `file.take(16 * 1024 + 1)` 限流读取；若读取字节数 `> 16_384`，立即拒绝返回 `desktop.discovery_oversized`，防止恶意超大文件耗尽内存。
3. **字段严格校验**：
   - `bootstrap_token` 必须严格匹配 64 位十六进制（`^[0-9a-fA-F]{64}$`），读入后立刻封装进 `zeroize::Zeroizing<String>` 并丢弃原始明文 buffer。
   - 监听地址解析为 `SocketAddr`，必须满足 `addr.ip().is_loopback()`（仅 `127.0.0.1` 或 `::1`）。
   - `pid` 必须为非零正整数。

### 5.2 Tauri IPC 命令契约（REST + SSE + Desktop Lifecycle）

#### 1) REST 转发命令：`workbench_fetch`

```rust
#[derive(Deserialize)]
pub struct WorkbenchFetchRequest {
    pub request_id: String,               // 用于取消飞行中请求
    pub instance_id: String,              // 仅标识工作区，零 token
    pub method: HttpMethod,               // GET | POST | PUT | DELETE
    pub path: String,                     // 相对路径，如 "/sessions?limit=50"
    pub body: Option<serde_json::Value>,
    pub headers: Option<HashMap<String, String>>,
}

#[derive(Serialize)]
pub struct WorkbenchFetchResponse {
    pub status: u16,
    pub body: Option<serde_json::Value>,
    pub raw_error_text: Option<String>,
}
```

Rust 层安全处理规则：
- **路径消毒**：`path` 必须以 `/` 开头，禁止包含 `..`、`\r`、`\n`、`://`、`\` 或控制字符；拼接为 `http://<loopback>/api/workbench/v1{path}`。
- **Header 白名单与强制覆盖**：丢弃并拒绝 JS 传入的任何 `authorization`、`host`、`origin`、`cookie` 请求头；Rust 层强制写入：
  - `Authorization: Bearer <Zeroizing token>`
  - `Origin: tauri://localhost`
  - `Accept: application/json`
  - （当 `body.is_some()` 时）`Content-Type: application/json`
- **401 单次透明刷新**：当外部 `zen-personal` 重启导致 token 轮换并首次返回 `401 workbench.unauthenticated` 时，Rust 层尝试**仅一次**重新安全读取 `<profile>/runtime/workbench.json`；若 token 变化且仍有效则透明重试一次，否则返回 401 给前端触发恢复流程。
- **取消支持**：提供 `workbench_abort_fetch(request_id: String)`，触发对应请求注册的 `CancellationToken` 中止正在等待的 HTTP 请求。

#### 2) SSE 流命令：`workbench_open_sse` & `workbench_close_sse`

基于 Tauri v2 `tauri::ipc::Channel<SseChannelMessage>` 实现有序、低开销、作用域隔离的实时事件流：

```rust
#[derive(Deserialize)]
pub struct WorkbenchOpenSseRequest {
    pub stream_id: String,
    pub instance_id: String,
    pub path: String,                     // 如 "/sessions/<id>/events"
    pub last_event_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SseChannelMessage {
    Open,
    Event { event: serde_json::Value },   // 已按 WorkbenchSseEvent 规范化的事件对象
    Error {
        status: u16,
        code: String,
        message: String,
        retryable: bool,
    },
    Closed,
}
```

关键生命周期设计：
- **Rust 侧 SSE 增量解析**：
  - 使用独立流式 UTF-8 增量行解析器（兼容 `\n` 与 `\r\n`、跨 chunk 多字节 UTF-8、多行 `data:`、`event:`、`id:` 字段）。
  - 自动丢弃 `:keepalive` 心跳注释，减少无谓 IPC 唤醒；按 `packages/sdk/src/sse/parser.ts` 同等语义组装 `WorkbenchSseEvent`（`schema_version: "zen.workbench.events/v1"`、`sequence_no` 优先取 JSON 内字段否则回退 `id:`、`event_type` 优先取 JSON 内字段否则回退 `event:`）。
  - 建连超时 10s，**不设置流读取总超时**（长连接按需持续接收），保持 `Last-Event-ID` 断线续传语义。
- **严格连接回收（保护 `max_sse_connections`）**：
  - `SseRegistry` 按 `stream_id` 保存 `CancellationToken` 与所属 `instance_id`。
  - JS 侧 `AbortSignal` 触发时立刻调用 `workbench_close_sse(stream_id)`，Rust 取消 token、立即 drop `reqwest` 响应流、递减 `SidecarSlot.active_sse_streams`。
  - WebView 页面重载/窗口销毁/应用退出时，Rust 自动批量取消全部残留 `stream_id`，绝不泄漏 `zen-personal` 的 SSE 连接配额。

#### 3) 桌面工作区管理命令：`desktop_*`

| Command | 入参 | 返回值（严格零 Token） | 说明 |
| --- | --- | --- | --- |
| `desktop_bootstrap` | 无 | `DesktopBootstrapPayload { active_workspace, recent_workspaces, sidecar_summary }` | 首次/常规启动自动拉起或复用默认/上次工作区 |
| `desktop_open_workspace` | `{ path: String }` | `WorkspaceReadyPayload { workspace, recent_workspaces, sidecar_summary }` | 打开指定本机目录（支持原生目录选择器返回路径），执行校验并接入/拉起 |
| `desktop_switch_workspace` | `{ instance_id: String }` | `WorkspaceReadyPayload` | 切换至最近/已注册工作区，必要时按需拉起并触发 LRU |
| `desktop_list_workspaces` | 无 | `{ active_instance_id, recent_workspaces, sidecar_summary }` | 查询最近工作区及各实例 `Managed` / `AttachedExternal` / `Stopped` 状态 |
| `desktop_remove_recent_workspace` | `{ instance_id: String }` | `void` | 从最近列表移除（若为当前非活跃托管实例则顺带优雅停止） |
| `desktop_restart_workspace` | `{ instance_id: String }` | `WorkspaceReadyPayload` | 托管侧崩溃后的手动一键重启（对 `AttachedExternal` 仅执行重新探活） |

### 5.3 `packages/sdk` 中的 `TauriIpcTransport` 设计

新增 `packages/sdk/src/transport/tauri.ts`，完整实现既有 `WorkbenchTransport` 接口：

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

核心行为规范：
1. **无硬依赖解耦**：`TauriIpcTransport` 通过依赖注入接收 `invoke` 与 `createChannel`，`@zen-agent/workbench-sdk` **不依赖 `@tauri-apps/api`**。`apps/desktop` 在入口处注入真正的 `@tauri-apps/api/core`（`invoke`、`Channel`），而 `apps/web` 与 Vitest 单测完全免受 Tauri 运行时依赖影响。
2. **固定能力标志**：
   - `readonly kind = 'tauri' as const`
   - `readonly supportsCrossPortInstances = true`
3. **非敏感凭证协议（Instance URI）**：
   - 规定 `credentials.baseUrl` 格式为 `tauri://instance/<instanceId>`（正则 `^tauri://instance/([A-Za-z0-9_-]{1,64})$`）。
   - `setCredentials(creds)` 仅解析并校验 `instanceId`，**完全忽略 `creds.bearerToken`**；若 `creds.baseUrl` 不符合 `tauri://instance/<id>` 格式，立即抛出 `WorkbenchApiError(400, 'workbench.invalid_instance', ...)`。
   - `getCredentials()` 永远返回 `{ baseUrl: 'tauri://instance/' + activeInstanceId, bearerToken: '' }`（无活动实例时返回 `null`），确保 JS 侧绝无 token 可读取。
4. **与 `BrowserFetchTransport` 一致的错误语义**：
   - `fetchJson` 收到非 2xx 响应时，复用同一套 `isErrorEnvelope` 判定将 `zen.workbench.error/v1` 映射为 `WorkbenchApiError`；收到 `401 workbench.unauthenticated` 时触发 `onUnauthorized(instanceId)`。
   - `openEventStream` 通过 `createChannel<TauriSseChannelMessage>()` 接收 `Open` / `Event` / `Error` / `Closed`，并在 `options.signal` abort 时调用 `workbench_close_sse` 后静默结束（不触发 `onError`），100% 兼容现有 `connectSessionEventStream` 的指数退避重连循环。

### 5.4 `packages/ui` 零改动复用与工作区切换状态清理

核查 `packages/ui` 源码（`ZenWorkbenchApp.tsx`、`WorkbenchHeader.tsx`、`workbenchStore.ts`）发现一个必须精确处理的细节：
- 当 `transport.supportsCrossPortInstances === true` 且 `AgentInstanceRegistry` 非空时，`WorkbenchHeader` 会自动渲染内置 `<select aria-label="Workbench Instance">` 下拉框；用户切换下拉项时，触发：
  ```ts
  const next = registry.setActive(e.target.value);
  void connectWithCredentials(next.credentials);
  ```
- 而 `useWorkbenchStore.connectWithCredentials(creds)` 第一步先调用 `client.transport.setCredentials(creds)`，随后请求 `getCapabilities()` 和 `refreshCore()`，但它本身**不会主动清空上一个工作区的 `activeSessionId` 与 SSE 订阅**。
- **零改动 `packages/ui` 的优雅解法**：
  1. `apps/desktop` 在构造 `TauriIpcTransport` 时传入 `onInstanceChange(prevId, nextId)` 回调。
  2. 当 `prevId !== null && prevId !== nextId` 时，`onInstanceChange` 在 `setCredentials(creds)` 内**同步执行**：
     - 调用 `useWorkbenchStore.getState().stopEventStream()` 立即关闭旧工作区 SSE 流；
     - 调用 `useWorkbenchStore.setState(...)` 清空 session 级状态切片（`activeSessionId: null`、`activeSession: null`、`transcript: []`、`pendingApprovals: []`、`pendingInteraction: null`、`shellRuns: null`、`programRuns: []`、`sessionSkills: null`、`streamState: createInitialSessionStreamState()`、`bannerError: null`）；
     - 异步触发 `desktop_switch_workspace` 通知 Rust 更新 `last_workspace_path`（同时 `workbench_fetch('/capabilities')` 也会按需自动拉起目标工作区 sidecar）。
  3. 紧接着 `connectWithCredentials` 执行 `getCapabilities()` -> `refreshCore()`，因 `activeSessionId === null`，`refreshCore()` 自动选中新工作区首个 session 并开启新工作区 SSE 流。
- **原生「打开目录」与状态栏扩展**：
  - 通过 `<ZenWorkbenchApp plugins={[desktopWorkspacePlugin]} />` 的 `WorkbenchHostPlugin.headerActions` 在顶栏注入：
    - **打开文件夹按钮**：调用 `@tauri-apps/plugin-dialog` 原生目录选择框 -> `desktop_open_workspace` -> 注册进 `AgentInstanceRegistry` -> 切换激活；
    - **引擎状态微标**：展示当前工作区是 `Managed` 还是 `External` 复用态及活跃托管数（如 `1/2`）。
- **结论**：全程无需修改 `packages/ui` 任何一行代码。

---

## 6. 安全模型与 Tauri v2 最小权限配置

### 6.1 威胁模型与纵深防御矩阵

| 威胁场景 | 潜在风险 | 防护措施 |
| --- | --- | --- |
| WebView XSS / 恶意外部内容读取凭证 | 窃取 `bootstrap_token` 越权调用本机 Agent | 零 Token 暴露 IPC：token 仅存 Rust `Zeroizing<String>`，JS 不可见、不可读、不可伪造 `Authorization` 头 |
| 恶意符号链接 / 超大 `workbench.json` | 任意文件读取或桌面壳内存 OOM | `O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT` 拒绝软链与 Junction；`take(16 KiB + 1)` 严格截断拒绝 |
| 篡改 `workbench.json` 指向外网/内网主机 | 桌面壳变身 SSRF 代理并泄露 Bearer Token | 强制 `SocketAddr::ip().is_loopback()`；`reqwest` 禁用代理 `.no_proxy()` 与禁用重定向 `Policy::none()` |
| IPC `path` 路径穿越或 Header 注入 | 访问非 `/api/workbench/v1` 路径或伪造 Host/Origin | 严格校验 `path` 必须以 `/` 开头、禁止 `..`/`\r\n`/`://`；Rust 侧强制剥离并覆盖 `Authorization`/`Host`/`Origin` |
| 企业 `team_enforced` 工作区被绕过 | 违反组织安全策略在本地开放 personal 控制面 | `profile.rs` 启动/接入前 fail-closed 拒绝，不修改 `service.json`，不拉起 sidecar |
| 桌面壳异常崩溃遗留后台引擎 | 孤儿 `zen-personal` 持续占用端口与 ONNX 内存 | Windows Job Object（`KILL_ON_JOB_CLOSE`）+ macOS 进程组管理；外部进程单独标记永不误杀 |

### 6.2 Tauri v2 Capability 与 CSP 约束

- **`src-tauri/capabilities/default.json`**（最小权限原则）：
  - 仅授予主窗口（`main`）：
    - `core:window:allow-show`、`core:window:allow-hide`、`core:window:allow-set-focus`
    - `dialog:allow-open`（仅用于目录选择）
    - 应用自定义 `workbench_*` 与 `desktop_*` IPC 命令
  - **严禁**向 WebView 开放 `shell:allow-execute`、`fs:*`、`http:*` 等高危通用插件权限。
- **WebView CSP（`tauri.conf.json`）**：
  ```text
  default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
  ```
- **日志脱敏**：
  - `SidecarSlot` 手动实现 `Debug` 隐藏 `token`（固定输出 `"[REDACTED]"`）。
  - 诊断日志与 stderr 摘要输出前经过正则脱敏（屏蔽 `Bearer ...` 与 64-hex token 模式）。

---

## 7. 异常处理与用户恢复体验

| 错误码 | 触发场景 | 桌面端表现与恢复动作 |
| --- | --- | --- |
| `desktop.team_enforced` | 目标工作区 `service.json` 启用 `team_enforced` | Fail-Closed 卡片提示原因，提供「切换其他工作区」与「打开新目录」按钮，不修改配置、不启动引擎 |
| `desktop.invalid_service_config` | `service.json` JSON 解析失败或结构非法 | Fail-Closed 卡片显示文件路径与解析错误，提供「重试」与「切换工作区」 |
| `desktop.local_workbench_disabled` | `service.json` 显式配置 `local_workbench.enabled = false` | Fail-Closed 卡片提示配置路径及开启说明 |
| `desktop.ort_dylib_missing` / `desktop.sidecar_missing` | 安装包文件损坏或被杀毒软件误删 | 完整性错误提示，引导重新安装 |
| `desktop.discovery_invalid` | `workbench.json` 为符号链接、超 16 KiB 或非回环地址 | 安全拒绝提示（fail-closed），不接入该文件 |
| `desktop.sidecar_start_timeout` / `desktop.sidecar_exited` | `zen-personal` 启动超时或异常退出 | 展示可折叠的脱敏 stderr 尾日志 +「重试启动」/「切换工作区」 |
| 运行时 `401 workbench.unauthenticated` | 外部进程重启轮换 token 或认证失效 | Rust 自动重试读取 `workbench.json` 一次；仍失败时展示桌面态重连/重启提示（不要求用户手输 token） |
| 运行时托管侧崩溃 | 子进程运行中意外退出 | Rust 监听子进程退出并广播 `desktop://sidecar-status` 事件；顶栏告警并提供「一键重启工作区引擎」 |

---

## 8. 全链路验证方案

### 8.1 Rust 原生壳单测与集成测试（`cargo test`）

在 `apps/desktop/src-tauri` 下执行 `cargo test`，覆盖全部核心安全与生命周期逻辑（无需真实打包即可在 CI 快速运行）：

| 测试模块 | 核心用例 |
| --- | --- |
| `discovery.rs` 单测 | 1. 合法 `workbench.json` 读取并返回 `Zeroizing<String>`；<br>2. 符号链接 / Windows Junction 拒绝；<br>3. 文件体积 `16_384` 字节边界通过、`16_385` 字节拒绝；<br>4. 非回环监听地址（`0.0.0.0`、`192.168.1.2`）拒绝；<br>5. 非 64-hex token 拒绝；<br>6. `Debug` 输出断言不包含明文 token |
| `profile.rs` 单测 | 1. 首次自动创建默认目录并初始化；<br>2. 已有 `service.json` 缺失 `local_workbench` 时幂等补全且保留其他全部字段；<br>3. `team_enforced: true` 严格 fail-closed 且文件 mtime/内容未变更；<br>4. 非法 JSON 与显式 `enabled: false` fail-closed；<br>5. 非回环 `listen_address` fail-closed |
| `state.rs` 单测 | 1. `desktop-state.json` 原子写入与重读；<br>2. 最近工作区去重、排序与上限裁剪；<br>3. 损坏文件自动备份并降级默认状态 |
| `sidecar.rs` 集成测试（Mock Sidecar） | 1. 受管拉起注入 `ORT_DYLIB_PATH` 环境变量验证；<br>2. 外部已有活跃进程（mock server + 合法 `workbench.json` + 存活 PID）时直接 `AttachedExternal` 复用，不重复拉起；<br>3. 托管上限 `cap = 2`：依次打开 WS1、WS2、WS3 时，空闲 WS1 被优雅回收、总托管数 `<= 2`；<br>4. 活跃任务保护：WS1 存在活跃 SSE/任务时不静默强杀；<br>5. 完整退出：全部 `Managed` 进程退出且无孤儿进程，`AttachedExternal` 进程保持存活 |
| `ipc.rs` & `sse.rs` 集成测试（本地 Mock HTTP/SSE Server） | 1. `workbench_fetch` 自动注入 `Bearer` 与 `Origin: tauri://localhost`；<br>2. 拒绝 JS 传入的 `Authorization`/`Host`/`Origin` 覆盖与 `../` 路径穿越；<br>3. 401 时执行单次 `workbench.json` 刷新重试；<br>4. SSE 跨 chunk 多字节 UTF-8 与多行 `data:` 解析、忽略 `:keepalive`、`Last-Event-ID` 透传；<br>5. `workbench_close_sse` 立即断开后端连接并递减 `active_sse_streams` |

### 8.2 `packages/sdk` Vitest 契约测试

执行 `pnpm --filter @zen-agent/workbench-sdk test`（新增 `packages/sdk/tests/tauri_transport.test.ts`）：

1. **接口与能力标志**：断言 `transport.kind === 'tauri'`、`transport.supportsCrossPortInstances === true`。
2. **零 Token 不变量**：
   - `setCredentials({ baseUrl: 'tauri://instance/ws_abc123', bearerToken: 'secret-should-be-ignored' })` 后，`getCredentials()` 返回 `bearerToken: ''`；
   - `invoke('workbench_fetch', ...)` 载荷中不含 `bearerToken` 或 `Authorization`；
   - 非法 `baseUrl`（如 `http://127.0.0.1:43123/...`）直接拒绝。
3. **实例切换钩子**：切换 `instanceId` 时同步触发 `onInstanceChange(prevId, nextId)`；重复设置相同 `instanceId` 不误触发。
4. **错误信封一致性**：`400`/`401`/`403`/`404`/`409`/`503` 与 `zen.workbench.error/v1` 映射行为与 `BrowserFetchTransport` 100% 对齐；`401 workbench.unauthenticated` 触发 `onUnauthorized`。
5. **SSE Channel 契约与重连**：验证 `Open` -> `Event` -> `Error` -> `Closed` 生命周期、`lastEventId` 传递、`AbortSignal` 立即触发 `workbench_close_sse` 且不回调 `onError`，并与 `connectSessionEventStream` 联测断线重连。
6. **47 Ops 兼容性与既有回归**：
   - 使用 `TauriIpcTransport` 驱动 `WorkbenchClient` 全量路径/方法/查询参数序列化检查；
   - 执行全仓 `pnpm check:contract && pnpm typecheck && pnpm test`，确认 `packages/ui` 与 `apps/web` 零回归。

### 8.3 Windows 与 macOS 真实打包冒烟验收标准

在**干净的 Windows（x64）与 macOS（Apple Silicon，可选加测 Intel）机器/虚拟机**（无 Rust/Node 工具链、无预置 `~/ZenWorkspace`）上执行真实安装包验收，全部条目须 100% 通过：

| 验收项 | 操作步骤 | 预期通过标准 |
| --- | --- | --- |
| 1. 产物 Staging 与构建 | 执行 `stage-sidecar.mjs`（校验 SHA-256）+ `tauri build` | Windows 成功产出 `.exe`（NSIS）与 `.msi`；macOS 成功产出 `.dmg` 与 `.app`；产物中不含 embedding 模型权重 |
| 2. 零门槛首次启动 | 安装并双击启动桌面端 | 自动创建 `~/ZenWorkspace`，无需输入 Token 直接进入 `<ZenWorkbenchApp />`；`/capabilities`、会话创建、对话流式输出正常；无 ORT 动态库加载错误 |
| 3. 零 Token 暴露审计 | 在开发构建打开 WebView DevTools / 导出前端内存快照 | `localStorage`、`sessionStorage`、Zustand store、DOM 及 JS IPC 参数中均**零出现** `bootstrap_token` 明文 |
| 4. 单实例唤醒 | 应用运行或最小化到托盘时，再次双击桌面图标 | 不产生第二个桌面进程，原有主窗口立即显示并前置聚焦 |
| 5. 多工作区切换与 LRU 上限 | 顶部打开目录 B，再打开目录 C，反复在 A/B/C 间切换 | 切换后会话与 SSE 正确隔离刷新；系统进程列表中托管 `zen-personal` 数量始终 `<= 2`，最久未用空闲引擎被优雅回收 |
| 6. 外部进程复用与不误杀 | 手动在终端对目录 X 启动 `zen-personal`，再在桌面端打开目录 X，最后从托盘彻底退出桌面端 | 桌面端直接复用外部进程（不重复拉起）；桌面端彻底退出后，外部 `zen-personal` 进程仍存活可访问 |
| 7. 关窗最小化与后台任务保护 | 发起耗时 30s 的异步 Shell 命令，运行中点击窗口关闭按钮，等待 10s 后从托盘恢复窗口 | 主窗口隐藏至托盘，异步 Shell 未中断；恢复窗口后 Live Multi-Handle Strip 与输出 Artifact 状态完整 |
| 8. 彻底退出零孤儿进程 | 点击托盘「彻底退出 Zen Workbench」 | 5 秒内桌面壳与全部托管 `zen-personal` 进程完全退出；`Get-Process zen-personal` / `pgrep -a zen-personal` 确认零托管残留 |
| 9. Fail-Closed 校验 | 打开含 `team_enforced: true` 或损坏 JSON 的工作区目录 | 明确展示 Fail-Closed 提示，未修改 `service.json`，未拉起 sidecar |
| 10. 系统代理抗干扰 | 开启本机 HTTP 代理（如 `127.0.0.1:7890`）后操作工作台 | 桌面壳直连 `127.0.0.1` 不受系统代理影响，REST 与 SSE 稳定正常 |

---

## 9. 实施里程碑规划（供确认后执行）

| 阶段 | 交付内容 | 退出准入标准 |
| --- | --- | --- |
| **M1：SDK 传输层与 Staging 工具** | `packages/sdk/src/transport/tauri.ts`、`tauri_transport.test.ts`、`scripts/stage-sidecar.mjs` | SDK Vitest 全绿、`stage-sidecar.mjs` 本地与校验模式验证通过 |
| **M2：Tauri v2 Rust 核心壳** | `apps/desktop/src-tauri`（`discovery`、`profile`、`state`、`sidecar`、`sse`、`ipc`、`tray`、`capabilities`） | `cargo check` / `cargo test` 全绿（含 mock sidecar 集成测试） |
| **M3：桌面前端薄壳与插件** | `apps/desktop/src`（`DesktopApp`、`workspacePlugin`、`DesktopErrorView`），零改动接入 `<ZenWorkbenchApp />` | `pnpm typecheck && pnpm test` 全仓通过，本地联调 `zen-personal` 端到端跑通 |
| **M4：双平台真实打包与冒烟验收** | Windows（NSIS + MSI）与 macOS（DMG + APP）打包配置、图标、真实环境 10 项冒烟验收 | 8.3 全部 10 项验收标准通过 |

> **可选后端增强（非阻塞）**：后续可在 `zen-agent` 中补充 `zen-personal init-profile --enable-local-workbench` 子命令以进一步简化首次初始化路径；桌面端设计已兼容当前 `zen-agent v0.34.0`，不依赖该改动即可完整落地。
