# Zen Workbench Desktop M4 安装与冒烟验收

按[设计 §8.3](../specs/2026-12-30-zen-workbench-desktop-tauri-design.md#83-windows-与-macos-真实打包冒烟验收标准)执行。构建与验收分机进行。验收机使用干净用户或 VM 快照，不装 Node 或 Rust，首次启动前没有 `~/ZenWorkspace`、应用状态或运行中的引擎。先记录系统版本、架构、构建提交、引擎来源和安装包 SHA-256。每轮恢复快照，分别验收 NSIS、MSI 和从 DMG 安装的应用。

以下为 2026-12-31 的验收记录。W1–W11 对应文末的 Windows 实测证据。当前引擎使用 Taiyi `v0.4.8`，旧版交互记录另列。开发机已覆盖部分场景，仍需在干净机器上复核的项目标为“待验”。准备发布时，Windows x64 和 Apple Silicon 的适用项须全部通过。Intel 为扩展验证。日志、截图和附件不得包含令牌、个人路径、实际工作内容或签名凭据。

| 项 | 验收结果所需证据 | Windows x64 NSIS / MSI | macOS Apple Silicon | macOS Intel |
| --- | --- | --- | --- | --- |
| 1 | 引擎与安装包校验、内容审计、Mac 签名 | 通过 / 通过 W1 | 通过（临时签名） | 通过（临时签名） |
| 2 | 空白环境首启录像、流式聊天、面板 | 待验 / 待验 W2 | 待验 | 待验 |
| 3 | 存储、DOM、状态、IPC 与 CSP 检查 | 待验 / 待验 W3 | 待验 | 待验 |
| 4 | 二次启动前后 PID 和焦点、Dock 唤醒 | 待验 / 待验 W4 | 待验 | 待验 |
| 5 | A/B/C 端口、PID、面板与 LRU | 待验 / 待验 W5 | 待验 | 待验 |
| 6 | 外部引擎退出前后 PID、配置哈希、HTTP | 待验 / 待验 W6 | 待验 | 待验 |
| 7 | 30 秒后台任务、托盘恢复和产物 | 待验 / 待验 W7 | 待验 | 待验 |
| 8 | 彻底退出后托管 PID 全部消失 | 待验 / 待验 W8 | 待验 | 待验 |
| 9 | 强制结束、作业对象和陈旧发现文件恢复 | 待验 / 待验 W9 | 不适用 | 不适用 |
| 10 | 三种拒绝配置的哈希与进程记录 | 待验 / 待验 W10 | 待验 | 待验 |
| 11 | 系统代理开启时的会话与流式事件 | 待验 / 待验 W11 | 待验 | 待验 |

## 1. 在构建机核验产物

在仓库根目录执行，主机架构需与目标一致。下列命令使用相邻的干净 `zen-agent` 主仓库。先核对它与[桌面引擎固定提交](../../apps/desktop/zen-agent.rev)一致。若使用该提交独立编译的引擎，可将 `--zen-agent-dir ../zen-agent` 换为 `--bin <文件>`。发布资产的用法见 [README](../../README.md#desktop-development)。

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm build
engine="$(tr -d '\r\n' < apps/desktop/zen-agent.rev)"
test "$(git -C ../zen-agent rev-parse HEAD)" = "$engine" || exit 1
test -z "$(git -C ../zen-agent status --porcelain)" || exit 1
cargo build --locked --release --manifest-path ../zen-agent/Cargo.toml -p zen-personal &&
  pnpm stage:sidecar --source local --zen-agent-dir ../zen-agent --version "$engine" &&
  pnpm stage:sidecar --verify --version "$engine"
```

本轮引擎为 [`8bf752dc`](https://github.com/ddxsoft/zen-agent/commit/8bf752dc6971dc838909fdb55f3eb8cb5d5beeb6)，其五项 Taiyi 依赖均固定到 [`v0.4.8`](https://github.com/ddxsoft/taiyi-llm/tree/e2dc2fe9a1cc940daf63c18f47c189347b5a6ab0)。核对暂存清单中的提交、平台、文件名和 SHA-256。任何校验失败须停止发布。下列每条外部命令的退出码均须为 0，真实引擎测试须实际执行 5 项。

### Windows 构建机

使用 PowerShell 7 和 7-Zip。解包目录必须是本轮新建目录。管理员安装模式 `/a` 只用于展开 MSI 以检查载荷。

```powershell
$env:ZEN_DESKTOP_TEST_PERSONAL_BIN = (Resolve-Path apps/desktop/src-tauri/binaries/zen-personal-x86_64-pc-windows-msvc.exe).Path
pnpm desktop:smoke:real-sidecar
pnpm desktop:build:win
$bundle = (Resolve-Path apps/desktop/src-tauri/target/release/bundle).Path
$exe = Get-Item "$bundle/nsis/*.exe"
$msi = Get-Item "$bundle/msi/*.msi"
$work = Join-Path $env:TEMP ("zen-audit-" + [guid]::NewGuid())
7z x -y "-o$work/nsis" $exe.FullName
$arguments = '/a "{0}" /qn /norestart TARGETDIR="{1}\msi"' -f $msi.FullName, $work
$job = Start-Process msiexec.exe -ArgumentList $arguments -WindowStyle Hidden -PassThru -Wait
if ($job.ExitCode) { throw "MSI extraction failed" }
pnpm verify:desktop-bundle --platform win32 --bundle-dir "$bundle" --checksums-out "$bundle/SHA256SUMS.txt" --unpacked-dir "$work/nsis" --unpacked-dir "$work/msi" --staged-sidecar "$env:ZEN_DESKTOP_TEST_PERSONAL_BIN"
Get-FileHash -LiteralPath $exe.FullName,$msi.FullName
Get-Content "$bundle/SHA256SUMS.txt"
```

两种安装包均非空。两个解包目录应各只有一个与暂存哈希一致的 `zen-personal.exe`，包含桌面壳，不能含模型权重、ORT 动态库、测试引擎、`.env` 或 `workbench.json`。将两份安装包及清单复制到验收机的同一目录，在那里再次比对 `Get-FileHash -Algorithm SHA256 ./*.exe,./*.msi`。

### macOS 构建机

使用已校验的原生个人版引擎。Apple Silicon 和 Intel 分别在对应主机上构建，模拟引擎只用于测试。macOS 上的 Docker 工作区输出审批不可用，个人版默认使用本机执行路径。

```sh
export ZEN_DESKTOP_TEST_PERSONAL_BIN="$PWD/apps/desktop/src-tauri/binaries/zen-personal-$(rustc -vV | sed -n 's/^host: //p')"
pnpm desktop:smoke:real-sidecar
APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}" pnpm desktop:build:mac
bundle=apps/desktop/src-tauri/target/release/bundle
app="$bundle/macos/Zen Workbench.app"
test -x "$app/Contents/MacOS/zen-personal"
codesign --verify --deep --strict --verbose=2 "$app"
codesign --verify --strict --verbose=2 "$app/Contents/MacOS/zen-personal"
ditto -c -k --keepParent "$app" "$app.zip"
pnpm verify:desktop-bundle --platform darwin --bundle-dir "$bundle" --require-signed
hdiutil verify "$bundle"/dmg/*.dmg
(
  set -e
  archive="$(mktemp -d)"
  printf 'Extracted test copy in %s\n' "$archive"
  ditto -x -k "$app.zip" "$archive"
  archived="$archive/Zen Workbench.app"
  codesign --verify --deep --strict "$archived"
  mountpoint="$(mktemp -d)"
  hdiutil attach -readonly -nobrowse -mountpoint "$mountpoint" "$bundle"/dmg/*.dmg
  trap 'hdiutil detach "$mountpoint"' EXIT
  mounted="$mountpoint/Zen Workbench.app"
  codesign --verify --deep --strict "$mounted"
  for binary in zen-workbench-desktop zen-personal; do
    exe="Contents/MacOS/$binary"
    test -x "$mounted/$exe"
    lipo "$mounted/$exe" -verify_arch "$(uname -m)"
    test -x "$archived/$exe"
    cmp "$app/$exe" "$archived/$exe"
    cmp "$app/$exe" "$mounted/$exe"
  done
  ZEN_DESKTOP_TEST_PERSONAL_BIN="$mounted/Contents/MacOS/zen-personal" pnpm desktop:smoke:real-sidecar
)
```

检查 `.app` 内容与签名、DMG 完整性和 SHA-256，核验后移除临时解压目录。开发用临时签名只能用于本机验证。分发验收还需在验收机检查 Developer ID 与公证结果。将 DMG、应用 ZIP 和校验文件放在同一目录运行 `shasum -a 256 -c *SHA256SUMS.txt`。打开 DMG，拖入 Applications，执行 `spctl --assess --type execute --verbose "/Applications/Zen Workbench.app"`，保留结果。

## 2–5. 首启、凭据隔离、唤醒和切换

2. 在干净快照上安装并双击启动。录下从第一帧到工作台就绪的过程。确认自动创建 `~/ZenWorkspace/.zen-agent/service.json` 与 `runtime/workbench.json`，不闪现解锁页或密码输入框。点 **New**，选有流式能力的测试模型，发送“逐行输出一到五”。确认回复分段到达、刷新后无重复，Files、Runs、Skills、MCP 和 Memory & Ops 能正常打开。仅出现窗口或会话记录不能替代流式验证。
3. 使用同提交的验收构建在 WebView DevTools 中保留 Console 记录，覆盖加载、401、重启和切换。检查 CSP 违例数为 0。分别查找 localStorage、sessionStorage、DOM、Zustand 的客户端凭据、Tauri 调用参数和返回值中的令牌。可在桥接调用前后设断点，在作用域内检查 `bearerToken === ''`、`baseUrl` 以 `tauri://instance/` 开头。只记录布尔值与命中数，禁止复制发现文件内容。生产包不开调试器时须保留对应验收构建与生产包的差异说明。
4. 点关闭隐藏主窗口，重新双击应用。原 PID 保持不变，窗口恢复并前置，第二个进程退出。Mac 另测点击 Dock 图标的 Reopen，确认恢复原窗口。
5. 用 **Open Workspace Folder** 新建或选择 B 和 C，在 A、B、C 分别创建唯一测试会话，预置可区分的 MCP 名称、记忆与指标。用 **Workbench Instance** 快速切换，检查所有面板只显示当前目录数据。空闲情况下进入 C 后 A 被回收，回到 A 重新启动。记录各 PID、实际端口与托盘计数，任意时刻托管数不超过 2。配置文件中的默认端口不能替代对实际监听端口的检查。

```powershell
Get-Process -Name zen-workbench-desktop,zen-personal -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,Path
Get-NetTCPConnection -State Listen | Where-Object OwningProcess -In (Get-Process zen-personal).Id | Select-Object OwningProcess,LocalAddress,LocalPort
```

```sh
pgrep -x zen-personal
pgrep -f '/Zen Workbench.app/Contents/MacOS/zen-workbench-desktop'
lsof -nP -a -c zen-personal -iTCP -sTCP:LISTEN
```

切换前在另一个 PowerShell 窗口开始采样。此时尚未启动第 6 项的外部进程。在同一安装目录运行其他引擎也会被计入，先隔离验收环境。采样用于发现短暂超限，另以进程创建和退出事件复核采样间隙。

```powershell
$engine = Join-Path (Split-Path (Get-Process zen-workbench-desktop).Path) 'zen-personal.exe'
1..500 | ForEach-Object {
    $managed = @(Get-Process -Name zen-personal -ErrorAction SilentlyContinue | Where-Object Path -EQ $engine)
    [pscustomobject]@{ Time = [DateTime]::UtcNow.ToString('o'); Count = $managed.Count; Pids = ($managed.Id -join ',') }
    if ($managed.Count -gt 2) { throw 'More than two managed engines' }
    Start-Sleep -Milliseconds 20
}
```

每个引擎的 gRPC 和工作台服务均使用动态回环地址。不得出现 `50051` 抢占、跨工作区会话或面板残留。 本项以默认并发数和空闲工作区为准。另按[设计 §4.4](../specs/2026-12-30-zen-workbench-desktop-tauri-design.md#44-sidecarpool外部复用busy-aware-lru上限-2与零孤儿生命周期)复核忙碌时的保护策略。所有非当前候选都在运行任务时允许临时超额。确认任务未被中断，空闲后由巡检回收。

## 6. 外部引擎复用

另开一个终端并保持进程运行。指向实际安装位置，在新目录 X 初始化个人配置，仅配置静态 UI 并将允许来源留空。不要在已有工作区覆盖配置。

**Windows PowerShell**

```powershell
$bin = Join-Path (Split-Path (Get-Process zen-workbench-desktop).Path) 'zen-personal.exe'
$x = Join-Path $env:TEMP ("zen-external-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path "$x/static" -Force
Set-Content "$x/static/index.html" '<main>External</main>'
& $bin init-profile --root-dir $x
$config = "$x/.zen-agent/service.json"
$service = Get-Content -Raw -Encoding UTF8 $config | ConvertFrom-Json
$workbench = @{ enabled = $true; listen_address = '127.0.0.1:0'; static_dir = "$x/static"; allowed_origins = @() }
$service | Add-Member -NotePropertyName local_workbench -NotePropertyValue $workbench -Force
[IO.File]::WriteAllText($config, ($service | ConvertTo-Json -Depth 100), [Text.UTF8Encoding]::new($false))
Get-FileHash $config
& $bin serve --profile-dir "$x/.zen-agent" --bind-address 127.0.0.1:0
```

**macOS**

先用 `pwd -P` 获取临时目录的物理路径。数据库迁移会拒绝祖先目录中含有符号链接的配置路径。

```sh
bin="/Applications/Zen Workbench.app/Contents/MacOS/zen-personal"
tmp=$(mktemp -d) || exit 1
x=$(cd "$tmp" && pwd -P) || exit 1
mkdir "$x/static"
printf '<main>External</main>' > "$x/static/index.html"
"$bin" init-profile --root-dir "$x"
config="$x/.zen-agent/service.json"
osascript -l JavaScript - "$config" "$x/static" <<'JXA'
function run(argv) {
  const app = Application.currentApplication()
  app.includeStandardAdditions = true
  const cfg = JSON.parse(app.read(Path(argv[0])))
  cfg.local_workbench = {enabled:true, listen_address:"127.0.0.1:0", static_dir:argv[1], allowed_origins:[]}
  const file = app.openForAccess(Path(argv[0]), {writePermission:true})
  try {
    app.setEof(file, {to:0})
    app.write(JSON.stringify(cfg), {to:file})
  } finally { app.closeAccess(file) }
}
JXA
shasum -a 256 "$config"
"$bin" serve --profile-dir "$x/.zen-agent" --bind-address 127.0.0.1:0
```

在桌面端打开 X。标记应变成 **External**，原 PID 保持不变，能力请求为 HTTP 200，无 403。用托盘菜单彻底退出后，核对第 5 项命令输出及配置哈希。外部进程必须仍在。回到创建它的终端按 Ctrl+C 结束该测试进程，再重开桌面并切回 A。

## 7–11. 任务存活、退出、策略与代理

7. 在受控测试工作区中使用默认 Stub，向会话提交下面的单次工具请求。工作目录应是本轮专用的空白目录。先将包含唯一标记的约 512 KiB 普通文本放在 `m4-payload.txt`，触发大输出归档。Windows 引擎用 cmd 执行命令，Mac 用系统 shell。核实目录、命令和时长后仅批准一次。确认 Live Multi-Handle Strip 显示 1 个活动任务，关窗，等待 10 秒后从托盘“打开 Zen Workbench”恢复。确认同一任务仍在运行，完成后检查 Runs 中的 `exit=0`、View Artifact 的标记与 `m4-result.txt` 的内容 `done`。

在新工作区根目录生成测试文件，每次使用新的标记。下面两组命令分别适用于 Windows 和 Mac，每组的第二个代码块粘贴到 Stub 会话。

```powershell
$marker = "M4-" + [guid]::NewGuid()
$marker
Set-Content -LiteralPath ./m4-payload.txt -Value ($marker + "`n" + ("X" * 524288)) -Encoding Ascii -NoNewline
```

```text
tool:native.shell.run {"command":"echo M4-start & ping -n 31 127.0.0.1 >nul & echo done>m4-result.txt & type m4-result.txt & type m4-payload.txt","wait_secs":0}
```

```sh
marker="M4-$(uuidgen)"
printf '%s\n' "$marker"
{ printf '%s\n' "$marker"; head -c 524288 /dev/zero | tr '\000' X; } > m4-payload.txt
```

```text
tool:native.shell.run {"command":"echo M4-start && sleep 30 && echo done > m4-result.txt && cat m4-result.txt m4-payload.txt","wait_secs":0}
```

8. 记录托管 PID，点托盘“彻底退出 Zen Workbench”，复用第 5 项检查。桌面进程与所有托管子进程均退出，匹配其 PID 的发现文件已清理。外部 PID 不计入托管数。
9. 仅 Windows。在全新测试配置运行两个空闲工作区，用任务管理器的“详细信息”结束本轮桌面壳进程本身。不要结束整个进程树。确认 Job Object 回收两个子进程。重新启动后原工作区出现、旧发现文件被替换，记录新旧 PID 和会话请求结果。
10. 在三个新目录中分别创建 `.zen-agent/service.json`。用下面三行内容各写一个独立文件，最后一行故意损坏。打开目录前后核对 `Get-FileHash <文件>` 或 `shasum -a 256 <文件>`、进程和 `.zen-agent/runtime` 目录。预期显示 Fail-Closed，前两项为 `desktop.team_enforced`、最后一项为 `desktop.invalid_service_config`。不得改写配置、弹出解锁页或拉起新引擎。

```text
{"auth":{"mode":"team_enforced"}}
{"auth":{"mode":"local_dev_single_user"},"feishu":{}}
{
```

11. 在隔离验收机保存原系统代理设置，开启本机 HTTP 测试代理 `127.0.0.1:7890`，确认普通 HTTP 请求确实经过代理。重启桌面，加载会话、发送消息、切换工作区再观察 SSE。回环请求须正常，代理日志不应出现工作台请求。测试结束恢复并核对原配置。仅注入进程级代理变量不能签署此项。

## 本轮可复核证据

以下记录区分开发机、CI 和干净验收机。环境缺失的项目保留待验，不从单元测试或编译结果推断。

### 当前引擎与 CI

[桌面构建 52907712119](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119) 使用 Workbench [`3511f30`](https://github.com/ddxsoft/zen-workbench/commit/3511f3035b18c4ff898c6a04cf38703a09962d43) 和 `zen-agent` [`8bf752dc`](https://github.com/ddxsoft/zen-agent/commit/8bf752dc6971dc838909fdb55f3eb8cb5d5beeb6)。工作流从固定提交获取源码，用 `--locked` 拉取依赖，随后用 `--frozen` 构建。引擎清单中的版本是上游完整提交号。桌面应用版本仍为 `0.34.0`。`zen-agent v0.34.0` 标签未移动。

- [工作区检查](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/job/163797440998)通过。三平台均核对了引擎提交和文件哈希，编译日志包含全部五项 Taiyi `v0.4.8` 依赖和 `e2dc2fe9`。`cargo tree --frozen -e normal -p zen-personal` 显示五项生产依赖均来自该提交。锁文件中其余 614 项与原版相同。本机在最终提交上使用 `cargo test --frozen` 复核，Taiyi 桥接层 64 项和 OpenAI、Anthropic 兼容适配器 21 项均通过。
- [Windows x64](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/job/163797744853)通过 5 项真实引擎测试。解开两种安装包核对引擎后，CI 在临时运行机安装 MSI，比对桌面壳和引擎，再卸载并检查文件清理。
- [Apple Silicon](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/job/163797744873) 和 [Intel](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/job/163797744946) 各运行两轮真实引擎测试。第一轮运行暂存引擎，第二轮直接运行只读挂载 DMG 中的引擎，每轮 5 项。CI 用 `ditto` 解出应用 ZIP、用 `hdiutil verify` 检查镜像，用 `codesign` 检查签名和 `lipo` 核对架构。应用、ZIP 和 DMG 的桌面壳及引擎均有执行权限且对应文件内容一致。这里的签名为临时签名，尚未验证 Developer ID、公证、Gatekeeper 和干净机器交互。
- `zen-agent` 个人版的 [macOS](https://github.com/ddxsoft/zen-agent/actions/runs/52907320108/job/163796124575)、[Windows](https://github.com/ddxsoft/zen-agent/actions/runs/52907320108/job/163796124956) 和 [Linux](https://github.com/ddxsoft/zen-agent/actions/runs/52907320108/job/163796125176) 检查均通过。Windows 跳过只适用于 POSIX 的权限位用例。三平台均执行了 SQLite 迁移与恢复测试。macOS 运行机还覆盖不支持的文件代理拒绝写入、流式推理与用量顺序、守护进程启停、过期 PID 和配置副本隔离。
- 上游[全量 Linux 任务](https://github.com/ddxsoft/zen-agent/actions/runs/52907320108/job/163796124917)核对了 1,205 个 Docker 编译输入，随后在 [CLI 依赖隔离断言](https://github.com/ddxsoft/zen-agent/blob/8bf752dc6971dc838909fdb55f3eb8cb5d5beeb6/bins/zen-team/tests/edition_dependency_boundaries.rs#L199-L221)失败。[原版交付记录](https://github.com/ddxsoft/zen-agent/blob/5379909296a4f7df161d19e712b08bb8b99dc1cf/docs/operations/2026-12-30-zen-agent-v0.34.0-release-closure.md#L47)注明 `zen-agent-cli` 依赖 `zen-agent-app` 和 `zen-agent-adapters`。本轮断言指出 CLI 依赖 `zen-agent-app`。CLI 的 `Cargo.toml`、工作区清单和该断言所在文件与原版逐字节一致。被该步骤挡住的个人版、Workbench HTTP、CLI、Client 和 ACP 测试在 Windows 补跑，102 项通过，另有 4 个脚本通过 Bash 语法检查。Linux 全量任务仍为失败。

### 两次 macOS 阻塞的处理

先前两种架构都在引擎的 Linux 文件代理代码中编译失败。[平台修复](https://github.com/ddxsoft/zen-agent/commit/3d08d493ecdf4595e91da34eae19c1ccbe0730ae)让 macOS 使用个人版本机执行路径，不支持的 Docker 输出审批在读写文件前返回 `BackendUnavailable`。[守护进程修复](https://github.com/ddxsoft/zen-agent/commit/eb881e6657af578471d375b7cd6e282a50a6116a)核验 macOS 原生进程信息和配置路径。

升级到 [Taiyi v0.4.8](https://github.com/ddxsoft/zen-agent/commit/e497dfe338c55ebb94b7e6dc2c0b32224be423c1) 后，[首轮 Intel 构建](https://github.com/ddxsoft/zen-workbench/actions/runs/52901691069/job/163778052752)的暂存引擎通过测试，挂载 DMG 后在 LRU 场景新建工作区时报告 `live SQLite sidecar prevents migration`。SQLx 异步归还连接时，SQLite 的 WAL 可能仍未关闭。[修复](https://github.com/ddxsoft/zen-agent/commit/bfeeac6ca51f1de9295b4e2104a71f7bd88fe39f)在检查文件前明确等待迁移专用连接及其工作线程关闭，仍拒绝非空的 WAL 和 SHM 文件。Windows 上控制连接归还时序的回归用例连续通过 40 次。

### 当前 CI 安装包和校验和

本机复算三个原始 ZIP 的 SHA-256，与 GitHub 的上传摘要一致。另将六个文件的 SHA-256 与运行日志及随包清单逐项比对，结果一致。Mac 应用 ZIP 通过完整性检查。桌面壳和引擎均有执行权限，Mach-O 架构与目标相符，最低系统版本要求不高于应用声明的 macOS 12.0。原生 Mac 运行机完成了镜像挂载和签名检查。下载的两种 Windows 安装包内的引擎均为 x64，哈希与 Windows CI 的暂存记录一致。

| CI 下载 | 文件 | SHA-256 |
| --- | --- | --- |
| [Apple Silicon](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18307461299) | GitHub 原始 ZIP | `890cfcbf67bb2473eb5eea56cb6e223b1b97a3ac916e6d6f2d8cf200f16da04b` |
| [Apple Silicon](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18307461299) | `Zen Workbench.app.zip` | `d068cfa859e62fdc096f61b29097c07503947d676d4b75c9a2b76f997b400445` |
| [Apple Silicon](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18307461299) | `Zen Workbench_0.34.0_aarch64.dmg` | `33073d207bf346938eea196b977e89a61deb2e3a0f89e0f513bf3e725bd4b3e9` |
| [Intel](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18306694287) | GitHub 原始 ZIP | `0ecab144f902a287966ac62e99554d0e2a80062930efb31654233a2b98e06e18` |
| [Intel](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18306694287) | `Zen Workbench.app.zip` | `51bfc134d8cb1deec3d64eb4aef6ff4f2e4934ec92ddfca10665fcb686894266` |
| [Intel](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18306694287) | `Zen Workbench_0.34.0_x64.dmg` | `e84417fcc7344b2cbf3bf5fb99bf082466adc67724c7046f0d60b7945cc92433` |
| [Windows x64](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18307810896) | GitHub 原始 ZIP | `5b341d1fce8b93c31e42b957d2c83d8db2a23c5109173ee518f1bdfe76486c24` |
| [Windows x64](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18307810896) | `Zen Workbench_0.34.0_x64-setup.exe` | `b18735cb74d7ab316f8e3215578392b65ceeef4a0f120660585ee8f45313a80c` |
| [Windows x64](https://github.com/ddxsoft/zen-workbench/actions/runs/52907712119/artifacts/18307810896) | `Zen Workbench_0.34.0_x64_en-US.msi` | `5aa8538597c521994ede503d056f42ebe2f46a07251ac832540e68ef9e81a7f7` |

### Windows 本机记录

**W1 通过。** 在 Windows x64（系统内部版本 26300）对固定提交用 `cargo build --frozen --release -p zen-personal` 构建个人引擎。使用单独的编译目录和 `--source local --bin` 暂存，清单记录了完整的上游提交号。暂存引擎的 SHA-256 为 `182df438921da3fe1ddc23183b7e790576f92748c2972aea7de3bd53a8563287`。

分别用 7-Zip 和 `msiexec /a` 解出本轮的 NSIS 与 MSI 载荷。两包都只有一份与暂存引擎逐字节相同的 `zen-personal.exe`，未发现模型权重或独立 ORT 库。两份桌面壳与构建输出仅相差 Tauri 的三字节包类型标记。解出的两个引擎分别通过全部 5 项真实测试，未遗留对应测试进程。下表只适用于本机文件，CI 产物使用随包清单。

| 本地批次 | NSIS x64 SHA-256 | MSI x64 en-US SHA-256 |
| --- | --- | --- |
| Taiyi v0.4.8 | `14e338cccab3bc0ed2bb8004e672ac16ecf401ca947102446e1cec58ac13af28` | `df3bccf080ecd3fe6d5c27b862a58b826e3fc8feb627d61615a072a758c2c3b2` |

**本轮 W2、W4、W8、W9 的进程验证。** 从 NSIS 解包目录和 MSI 管理映像分别启动桌面程序，使用空白工作区、独立 WebView2 目录和只含系统目录的 PATH，设 `close_to_tray=false`。两次均自动创建工作区，第二实例以 0 退出且原引擎保持运行。强制结束本次测试的桌面壳后，托管引擎被回收，旧发现文件仍在。重启后引擎 PID 分别从 26864 变为 24528、从 3220 变为 13988。正常关窗退出码均为 0，托管引擎、发现文件和测试应用状态均已清理。这次每个实例只用一个工作区。另对两包分别运行 10 次三工作区新建、LRU 回收和切回测试，合计 20 次均通过。

### M1–M4 回归和路径审计

在仓库根目录设置第 1 项中的真实引擎绝对路径后执行。

```sh
engine="$(tr -d '\r\n' < apps/desktop/zen-agent.rev)"
pnpm stage:sidecar --verify --version "$engine"
pnpm build && pnpm check:contract && pnpm typecheck && pnpm test && pnpm test:scripts && pnpm desktop:test:rust
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --features test-mock-sidecar -- -D warnings
git diff --stat 3b3b6b4..HEAD -- packages/ui apps/web
git diff --exit-code 3b3b6b4..0715547 -- packages/ui apps/web
git diff --exit-code a72a5fb..HEAD -- packages/ui apps/web
```

- 构建、契约（45 条路径、47 个操作）、类型检查、格式和 Clippy 均通过。178 项通过，含 SDK 29、UI 17、桌面前端 49、脚本 14、Rust 单元 26、IPC 18、真实引擎 5、进程集成 20。子进程重复执行的用例只计一次。
- 按原计划以 `3b3b6b4` 为基线，原始差异为 14 文件、+726/−120，未达到字面上的零行。合并前的桌面提交范围在两个路径的差异为零。[合并提交 c08835c](https://github.com/ddxsoft/zen-workbench/commit/c08835c) 引入远端已有的更改。当前两目录与远端合并基线 `a72a5fb` 的 Git 树完全相同，未回退远端工作。初次交付时相邻 `zen-agent` 保持原提交。后续经授权在其主分支修复 macOS 打包并升级 Taiyi，原有 `v0.34.0` 标签保持不变。

### 历史记录（Taiyi v0.4.6）

以下两批使用 `zen-agent v0.34.0` 原标签 `5379909296a4f7df161d19e712b08bb8b99dc1cf`。交互记录用于追溯 W2–W11 的覆盖范围。升级后的安装包需要单独进行干净机器复核。

当时使用 Windows x64（系统内部版本 26300）。本地交互测试采用 `dda587b` 对应的桌面代码，重建和 [CI 运行 52868566626](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626) 使用 `3f5e3e967525c18973846d205307a3e44e23d52c`。两次提交间只变更了 CI 配置。两批安装包的文件哈希不同，下方分别列出。CI 独立构建，应以其随包清单校验。

- **Windows** 的 [工作区检查](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/job/163667920338)和 [x64 打包任务](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/job/163668269882)均通过。CI 从公开仓库拉取锁定的 `zen-agent v0.34.0` 和 `taiyi-llm v0.4.6`，完成 5 项真实引擎测试、双包解包核验，并在临时运行机实际安装 MSI。安装后的桌面壳、引擎与管理映像哈希相同，卸载后两文件均消失。[Windows 产物](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/artifacts/18291236626)的上传日志与 GitHub 产物元数据报告相同的 ZIP 摘要 `63febb907e370a71881ce52267db5c2c55637facae34aa92763d768a8a12bc13`。本机未完成对远端 ZIP 的独立复算。
- **macOS** 的 [Apple Silicon 重试](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/job/163706007623)和 [Intel 构建](https://github.com/ddxsoft/zen-workbench/actions/runs/52868566626/job/163668269837)均完成依赖获取。两个架构在上游 [filesystem_broker/unix.rs](https://github.com/ddxsoft/zen-agent/blob/5379909296a4f7df161d19e712b08bb8b99dc1cf/crates/zen-agent-adapters/src/filesystem_broker/unix.rs#L428) 编译失败，涉及 `O_PATH`、`SYS_openat2`、`SYS_renameat2`、`statx` 等 12 处 `E0425`。两个架构的桌面壳单元测试和模拟 IPC、进程测试通过。该次未运行真实引擎测试，也未生成 Mac 包。

旧批次用 `cargo build --locked --release` 构建上游固定提交，指定外部 `--target-dir`，再用 `--source local --bin` 暂存并复核。暂存引擎 SHA-256 为 `70b1388cf79c19fd480354c88c8c6b20746eae03424f86318b2881fc24ba7549`。两种安装包解包后都只有一份匹配的引擎。两份桌面壳与构建输出的字节差异仅为 Tauri 的三字节包类型标记。内容审计通过，未发现模型权重或独立 ORT 库。重建后的 NSIS 安装文件与解包载荷一致。以 NSIS 安装目录和 MSI 管理映像中的引擎分别运行真实套件，每次 5 项均通过。NSIS 卸载返回 0，测试安装目录、注册项和测试应用状态均已清除。

| 本地构建 | NSIS x64 SHA-256 | MSI x64 en-US SHA-256 |
| --- | --- | --- |
| 交互测试批次 | `fa3451712426ee7d1765199cc85668a1d4a1de1e5cd81e70f154b0ed7886a371` | `6800a27ec111dbf7f9569da9e54b8096b21151617a78e63f7a7f0e9ab71ef29c` |
| 旧版重建批次 | `e9f98da4e9a780c4cc22a92e97f32f29be79aced09e32ff6e238f0aa4e543918` | `675bdd3bad032876e812c8034e434363921b3629b2ffedbc9588ddbddd78330b` |

以下为开发机实测。NSIS 使用当前用户安装，MSI 在本机从管理映像启动。MSI 的系统安装与卸载在 CI 完成。启动监测使用临时 WebView2 测试配置和本地调试连接，未修改打包的 JS 或二进制。所有会话和工作区仅使用合成测试数据。

**旧版重建批次复测。** 分别从重建后的 NSIS 安装目录和 MSI 管理映像启动。每次都使用新的工作区、独立 WebView2 数据目录和只含 Windows 系统目录的 PATH。两次首启均创建工作区，第二实例均以 0 退出且未更换活动引擎。只强制结束测试壳，两个场景均回收原引擎并留下旧发现文件。重启后，NSIS 的引擎 PID 从 25256 变为 39380，MSI 映像从 35716 变为 14944。两次正常关窗退出码均为 0，子进程和发现文件已清理。此轮使用 `close_to_tray=false`，覆盖 W2、W4、W8、W9 的进程行为。

| 项 | 已观测结果 | 待复核范围 |
| --- | --- | --- |
| W2 | 首次安装自动创建 `~/ZenWorkspace`。另用空白目录和只含系统目录的 PATH 启动。28 帧覆盖加载与就绪，无解锁页或密码输入框。新会话收到 Stub 回复，SSE 已连接。 | 干净机双击全程录像、真实流式模型多段输出与全部面板。 |
| W3 | NSIS 与 MSI 映像在刷新、切换时各记录 141、153 个 IPC 请求和 135、147 份可读响应体。已检查的 IPC、DOM、两种存储和活动 Zustand 客户端均无明文令牌，`bearerToken` 为空，使用 `tauri://instance/`，CSP 违例为 0。 | 部分响应没有可读正文。401 有自动化覆盖，还要在验收机复核完整链路。 |
| W4 | NSIS 与 MSI 映像的第二进程均以 0 退出，原主进程继续运行，页面可见并获得焦点。 | 双击图标及 Mac Dock 操作。 |
| W5 | 在 A/B/C 中分别设置不同 MCP、记忆与会话。两种载荷切换后各自匹配，Ops 中三组时长为 55、22、46 ms。监听端口动态分配，未观察到固定端口冲突。修复短暂三进程重叠后，322 个连续采样中空闲切换由 2 到 1 再到 2，峰值为 2。 | 干净机复核实际托盘计数。另测忙碌任务保护和延后回收。 |
| W6 | X 只设 `static_dir`，允许来源为空。显示 External，`/capabilities` 返回 200，配置哈希一致。桌面壳异常结束和正常退出后，原外部 PID 均存活。 | 通过托盘退出再核对。 |
| W7 | 发出系统关窗请求，10 秒后以第二实例唤醒，活动 Shell 仍为 1。NSIS 和 MSI 映像中任务分别耗时 30,381 和 30,274 ms，退出码均为 0，结果为 `done`，View Artifact 中均有预置标记。 | 直接点击托盘恢复。 |
| W8 | 在 MSI 映像中设 `close_to_tray=false` 后发出正常关闭请求。桌面壳以 0 退出，两个托管 PID 及对应发现文件均消失，外部进程保留。 | 托盘“彻底退出”菜单的完整交互。 |
| W9 | 只强制结束 NSIS 桌面壳，两个子进程均被回收，残留发现文件可复现。重启后 A、C 分别更换 PID，原会话可读，能继续发送消息和接收 SSE。 | 干净机用任务管理器手动复测。 |
| W10 | 团队模式、非空飞书配置和损坏 JSON 在 NSIS 冷启动及刷新时均显示预期拒绝页，MSI 映像返回相同错误码。三份配置哈希不变，没有新引擎或运行时文件。 | 在两种干净安装上复核。 |
| W11 | 进程环境中将 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 设为 `http://127.0.0.1:7890`，清空 `NO_PROXY`。两种载荷的会话、切换和 SSE 均正常。 | 未改宿主系统代理，需在隔离机器上核对真实系统代理与代理访问日志。 |
