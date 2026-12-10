# 远程工作区验收记录

## 远端窗口的项目归类

远端主机的数据库中，真实模型会话 `729dae33` 已有关联的项目 ID，工作目录为 `/root/backup`。旧版 Core 在这条记录上未保留前端分组依赖的 `custom_workspace` 字段。兼容修复后，在远端窗口自己的「会话中心 → 项目 → backup」核对同一条已有会话，普通会话历史没有重复项。验证未修改原会话数据。[远端会话中心的项目归类](remote-workspace-evidence/50-remote-session-center-project.png)

## 真实模型对话与历史验收

在 Windows DEV 的 `onework-62 / backup`（SSH，`/root/backup`）临时配置 `glm-latest`。通过会话输入框发送验收提示，上游真实推理请求返回 HTTP 200，模型回复 `REMOTE-QA-AB7396D4`。远程 Core 会话 `729dae33` 的消息接口返回 HTTP 200，记录包含用户消息与状态为 `finish` 的模型回复。[远程模型对话](remote-workspace-evidence/48-remote-model-real-reply.png)

退出远程视图，再从桌面侧栏「远程项目 → backup」打开「DEV 实测 · GLM 远程对话」，核对同一会话 ID 与回复内容。测试期间模型服务的原始密钥保留在本机，远端仅使用临时连接。验收后已移除临时模型配置和转发，保留已持久化的对话记录。[侧栏历史记录](remote-workspace-evidence/49-remote-model-sidebar-history.png)

## 后台连接与远程项目会话

- 在 Windows DEV 使用 SSH 密码连接 `onework-62` 的 `/root/backup`。选择「在后台继续」后，弹窗收起，侧栏实时从「检查运行环境和项目目录」更新为「启动远程工作区」，最后显示已连接。点侧栏阶段可重新展开同一任务及其日志。[侧栏实时进度](remote-workspace-evidence/44-remote-sidebar-background.png) · [重新打开进度](remote-workspace-evidence/45-reopened-connection-progress.png)
- 在隔离的 DEV 远程工作区中，通过远端 Core 创建了一条测试会话，未发送模型消息。返回桌面后，真实会话出现在 `onework-62 / backup` 下面。直接点击可打开该会话。断开后仍能看到缓存的会话条目，再点击并连接可使用已保存的密码进入同一会话，核对会话 ID、标题和远端 HTTP 200。[项目下的会话](remote-workspace-evidence/46-remote-project-conversation.png) · [重连后打开的会话](remote-workspace-evidence/47-opened-remote-conversation.png)
- 用仅监听本机的临时 TCP 监听器停留在 SSH 检查阶段。收起弹窗后，可从项目行菜单取消连接。侧栏停止显示活动进度，日志最后一条为已取消。测试后移除了临时设备记录，保留 DEV 和用于查看的远程验收会话。
- TypeScript 类型检查及远程工作区相关单测通过。项目会话列表回归覆盖分页、目录匹配、手动移入其他项目的会话，以及旧会话的项目关联。

## 连接进度与侧边栏远程项目

- Windows DEV 在侧边栏「远程项目」查看 `onework-62 / backup`，从这里使用已保存的密码重连。连接中可展开日志，看到检查、启动等真实阶段。连接成功后从菜单进入设备设置，并核对设备显示为已连接。[连接进度与日志](remote-workspace-evidence/41-remote-connection-progress.png) · [侧边栏快捷菜单](remote-workspace-evidence/42-remote-sidebar-menu.png)
- 在 650 × 500 深色视口，用回环地址的关闭端口验证连接失败，确认当前错误、日志和底部重试按钮可访问。测试结束后移除了这条临时记录。[深色窄视口](remote-workspace-evidence/43-remote-failed-dark-narrow.png)
- TypeScript 检查及两组远程工作区相关测试共 55 项通过。

## SSH 凭据重连验收

- Windows DEV 选择「密码」后导入 `onework-62`，认证方式保持为密码。使用已授权的 SSH 账号首次登录，断开并刷新 DEV 界面，从设备再次点击连接。密码框为空并显示已保存在本机，重连后进入 `/root/backup`，认证接口返回 HTTP 200。[保存状态](remote-workspace-evidence/39-ssh-saved-password.png) · [密码重连项目](remote-workspace-evidence/40-ssh-password-reconnect.png)
- 通过独立记录手动指定私钥文件并连接同一服务器。断开后无需再次选择文件即可重连。验证密码及私钥路径存于主进程的系统加密文件中，浏览器连接记录没有明文密码或迁移后的私钥路径。修改目标后无法读取原连接的凭据。

## 正式版 3.0.23 连接记录恢复与远程会话复验（2026-12-10）

DEV 和正式版的 `onework.remoteWorkspaces` 先后丢过一次，远端工作区数据都没丢。远端目录按本地 profile 的 UUID 命名（`~/.local/share/one-work/remote-workspaces/<id>`），记录没了只是找不到路，目录和其中的会话仍在。逐个清点 onework-62 上的九个工作区，只有 `4342a952…` 有会话（`backup` 项目，2 条）。

- 恢复做法：localStorage 的 leveldb 是追加写，删除只是追加一条新值，旧值还留在 `*.log` 里。从 `%APPDATA%\One Work\Local Storage\leveldb\*.log`（DEV 则是 `%APPDATA%\dream-ui-Dev\…`）里取回原记录再写回，比重建一条可靠——**必须沿用原 `id`**，换了 id 等于指向一个空工作区。
- 复验结果：点侧边栏会话弹出预填好的连接表单，按「连接」约 5 秒开出远程窗口（复用远端已有 Core，下载与安装跳过），落在 `#/conversation/729dae33`，原文完整；「项目 → backup」下两条会话，「历史对话」为空、没有重复。

### 验证方法上的坑

- **不要用 `Stop-Process -Force` 结束桌面端。** localStorage 的 leveldb 按批刷盘，强杀会在日志尾部留下半条记录，下次启动时 CRC 对不上，**该条之后的写入全部被丢弃**——数据还在 `.log` 文件里，应用却读不到。本次就是这样把刚恢复的连接记录又弄丢了一次。要结束进程，先确认目标键已落盘（`grep -a <key> "…\Local Storage\leveldb\"*`），或给窗口发 `WM_CLOSE` 让应用自己退。
- **远程工作区窗口在「进入」之前没有尺寸。** 连接阶段只创建 `WebContentsView`，`addChildView` 和 `setBounds` 发生在 `REMOTE_WORKSPACE_ENTER`（`packages/desktop/src/process/services/remoteworkspace/index.ts`）。所以连接成功后直接对它截图会得到 `innerWidth: 0`、CDP 报 `Cannot take screenshot with 0 width`，这不是故障。
- **从非交互 PowerShell 启动的 Electron 主窗口是不可见的。** `Start-Process` 起的实例 `IsWindowVisible` 为 false，CDP 能连上、截图却超时。改从终端面板的交互式 shell 启动即正常。

## Docker 手填 TCP 地址实机验收（2026-12-09）

- Windows DEV 在「远程设备 → 新建连接 → Docker」选择「手动输入地址」，填写 `127.0.0.1:38762`，加载并选中 WSL Docker 引擎上实际运行的隔离容器 `onework-tcp-dev-qa`。保存后设备列表显示 `tcp://127.0.0.1:38762`。[TCP 地址与容器](remote-workspace-evidence/37-docker-tcp-address.png)
- DEV 检测到容器为 Debian 13、x86_64、glibc 2.41，选中标准 Core v0.1.113。通过设备列表的「进入工作区」打开 `/tmp/onework-tcp-project`。新会话显示测试容器和项目名，认证接口及目录读取接口均返回 HTTP 200，目录结果包含 `TCP-DEV-QA.txt`。[实际打开的项目](remote-workspace-evidence/38-docker-tcp-workspace.png)
- 验收使用仅监听 Windows `127.0.0.1` 的临时转发，将真实 Docker TCP 请求转到 WSL 内的 Docker Unix socket。最初通过 WSL 自带的 localhost 转发时，Windows Docker CLI 能列出容器，但 `docker exec` 未收到输出，DEV 在运行环境检查阶段报错。换用 Windows 本机转发后，CLI 与 DEV 均完成验证。未验证 TCP TLS 证书连接。
- 同时复核了本机 WSL 发现能力，DEV 可选中 `Ubuntu-22.04`。测试完成后清理了临时容器、转发和两条测试连接，DEV 保留在远程设备页。

## SSH 表单与 Docker 手填引擎（2026-12-09）

- Windows DEV 验证 SSH 主机与用户名可独立填写，粘贴 `user@host` 时自动拆分。新建 SSH 默认目录为 `/home/onework`，可修改为 `/root/backup`。[SSH 表单截图](remote-workspace-evidence/33-ssh-username-default.png)
- 从本地 SSH config 搜索并选中 `onework-62`，按别名连接 CentOS 8 原生 SSH。DEV 检测到 glibc 2.28，并选择 `v0.1.113-glibc-2.28`。从设备列表进入 `/root/backup`，会话认证接口返回 HTTP 200。[SSH 项目截图](remote-workspace-evidence/35-imported-ssh-workspace.png)
- Docker 选择「手动输入地址」，填入 `ssh://onework-intranet-dev`，加载并选中实际运行的企业版 `one-work-app-1` 容器，项目目录填写 `/app`。DEV 检测到 glibc 2.41，并选择标准 Core v0.1.113。从设备列表进入 `/app`，会话认证接口返回 HTTP 200。[手填引擎和容器截图](remote-workspace-evidence/34-docker-manual-engine.png) · [Docker 项目截图](remote-workspace-evidence/36-docker-manual-workspace.png)
- 16 个受影响的 Vitest 文件共 147 项通过。TCP 地址的实机验证见上节。

## 主线打包的 Core v0.1.112 兼容包

从 Core 标签 `v0.1.112` 构建了独立的 Linux x86_64 glibc 2.28 运行包。主程序和 ONNX 库均通过符号检查。与现有 DEV 会话并行，在同一 CentOS 8 宿主机用独立的临时数据目录启动该包，工作目录设为 `/root/backup`，并核对 `/health` 返回版本 `0.1.112`。下方的界面截图来自 v0.1.109 的原生 SSH 验收。

## CentOS 8 原生 SSH 验收（2026-12-08）

| 检查     | 实测结果                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 目标主机 | `62.234.93.202`，CentOS 8，x86_64，内核 `4.18.0-348.7.1.el8_5.x86_64`，glibc 2.28                                                        |
| 自动选择 | DEV 检测到 `centos:8` 和 glibc 2.28，从 v0.1.109 发布页的独立校验清单选中 `v0.1.109-glibc-2.28`，下载并验证 SHA-256 后经 SSH 上传安装    |
| 运行位置 | 远端 `dreamcore --version` 返回 `0.1.109`。核对启动进程的可执行文件位于 2.28 兼容包目录，进程与宿主机 PID 1 在同一个挂载命名空间         |
| 打开项目 | Windows DEV 在原窗口打开 `/root/backup`，会话项目标签显示 `62.234.93.202 / backup`，认证接口和目录接口均返回 HTTP 200，读到 1 个目录条目 |
| 验收范围 | 使用原生 SSH 完成连接、安装、启动和只读打开。DEV 保持在项目里。其他架构和更低 glibc 版本本轮未做真机验收                                 |

[SSH 设备已连接](remote-workspace-evidence/31-native-ssh-device-connected.png) · [实际进入 /root/backup](remote-workspace-evidence/32-native-ssh-backup-workspace.png)

构建使用 Core 的 `v0.1.109` 标签、Rust 1.95.0、cargo-zigbuild 0.24.1、Zig 0.15.2，以及目标 `x86_64-unknown-linux-gnu.2.28`。Core 主程序及发布包内的 ONNX 动态库都通过 `GLIBC_2.28` 符号检查。兼容包和独立校验清单已附加到 [Core v0.1.109 发布](https://github.com/gaogg521/dream-core/releases/tag/v0.1.109)，SHA-256 为 `568b496019d77a369d7a7b9046b96e7bf397b0ed9930366391f611b4de93bc12`。

## 同窗进入工作区验收（2026-12-08）

- 在 Windows DEV 的「远程设备」选择企业版 Docker 容器 `one-work-app-1` 的 `/app`，通过界面完成连接。设备进入「已连接」且默认折叠，原窗口仍停留在设备列表。[连接成功后的设备列表](remote-workspace-evidence/27-enterprise-device-ready.png)
- 展开设备，点击「进入工作区」。Windows 只显示一个 Electron 主窗口，远程会话默认项目为 `app`，远程认证接口和项目目录读取都返回 HTTP 200，读到 7 项。点击标题栏「返回设备列表」后回到原列表且保持连接，再次进入复用同一远程页面。[同窗打开企业版项目](remote-workspace-evidence/28-enterprise-same-window.png)
- 用此前真实 SSH 检查留下的失败记录核对新提示。远端 SSH 认证已通过，宿主机 glibc 2.28 低于当前 Dream Core 的 2.35 要求。此前同机 Debian 容器挂载原目录已成功打开项目，临时容器已清理。[兼容性提示](remote-workspace-evidence/29-ssh-compatibility-guidance.png) · [用户操作指南](remote-workspace.zh-CN.md#ssh-登录后提示-glibc-不兼容)
- Windows DEV 打开企业版容器 `one-work-app-1` 的 `/app` 后，输入框下方显示「one-work-app-1 / app」，悬停显示 `one-work-app-1:/app`。[会话项目标签](remote-workspace-evidence/30-remote-project-label.png)
- 对实际 Linux x86_64 发布包 v0.1.109 执行 `readelf --version-info`。主程序最高需要 `GLIBC_2.34`，其中包括 `__libc_start_main`，随包的 `libonnxruntime.so` 最高需要 `GLIBC_2.28`。现有预检的 2.35 是支持基线，尚未在 glibc 2.34 环境完成运行验收。
- 本次验收核对连接、进入、返回和再次进入。企业容器未配置模型，未发送 AI 消息。macOS 和 Linux 桌面端的同窗布局未验收。

验收日期为 2026-12-07。记录包含 15 项功能场景、六套桌面配色和最大应用字号下的窄窗口检查。

## 2026-12-08 DEV 回归

在 Windows 的功能分支执行 `bun install --frozen-lockfile` 同步依赖，由 `bun run dev` 启动 Electron。复用的验收数据由 Core v0.1.109 读取，通过 `DREAM_BACKEND_BIN` 指定该版本。确认主进程成功启动，并能从新会话的项目菜单打开远程工作区。

运行环境和认证方式改用文字及选中下划线。保存记录使用平铺列表，选中行以左侧细线标识。使用预置连接记录检查回填，实际切换 SSH、WSL、Docker 和密码、私钥，确认表单随选项更新。在 545 × 670 的视口按 22px 字号检查记录行高度、滚动及底部按钮。保存记录为测试数据。本轮聚焦启动和界面，连接功能的实测结果见下方 2026-12-07 的记录。

[赛博蓝](remote-workspace-evidence/10-flat-cyber-blue.png) · [月光银](remote-workspace-evidence/11-flat-moonlight.png) · [22px 窄窗口](remote-workspace-evidence/12-flat-large-font.png)

### 项目入口、Docker 选择和短窗口

- 从新会话打开「在项目中工作」。远程连接位于搜索框之后、最近项目及本地目录操作之前。[入口截图](remote-workspace-evidence/13-entry.png)
- Windows DEV 实际列出本机 Docker contexts 和 Ubuntu 22.04 WSL。停止状态的 Docker Desktop context 显示不可达提示。切换到 WSL 后能搜索并选中实际运行的企业版应用容器，再切回离线引擎时，旧容器选择失效且连接按钮禁用。
- 在 1120 × 545 视口将应用字号设为 22px，检查远程表单使用 15px、标题使用 17px，内容可滚动，点击测试确认底部主按钮在视口内。Linux x86_64 目标的 glibc 2.28 在下载前显示版本提示。[短窗口和兼容性提示](remote-workspace-evidence/16-ssh-compact-compatibility.png)
- 公司宿主机放行 DEV 并添加测试公钥后，使用 Windows OpenSSH 登录，建立原生 SSH Docker context。由该 context 列出健康的企业版应用容器，在 DEV 选择它并对 `/app` 跑产品的只读预检，输出 `x86_64-unknown-linux-gnu`。测试使用线上容器的只读操作，未在该容器中安装或启动额外的 Core。[企业版容器选择](remote-workspace-evidence/14-docker-picker.png)

### SSH 实机验收

1. 客户端在用户提供的公网 Linux 服务器上完成 SSH 密码认证。首次失败点分别为发布包下载中断和目标系统 glibc 2.28。现在下载请求会在单段失败时有限重试，且在下载前给不兼容的 x86_64 系统显示 glibc 2.35 要求。
2. 在同一台服务器上用隔离 Debian 12 容器提供兼容的运行环境，将实际项目目录以只读方式挂载到 `/qa-project`。安装时使用完整 SHA-256 校验通过的 Dream Core v0.1.109 发布包。
3. Windows DEV 通过 SSH 打开独立工作区。确认 Core 登录成功，已认证的目录接口返回 HTTP 200，且新会话面板显示默认项目 `qa-project`。远程窗口刷新、切换新会话时都能保留连接指定的默认目录。此次打开使用容器的 glibc 2.36。宿主系统原生安装仍受 glibc 2.28 限制。[SSH 工作区](remote-workspace-evidence/15-ssh-project.png)

四个相关 Vitest 文件共 67 项通过，包括下载中断重试、Docker 引擎参数和远端项目默认目录回归用例。

### 远程设备及本机发现

- Windows DEV 的设置页显示「远程连接」「频道」「远程设备」三个并列标签。切换频道后，远程设备标签内可以搜索已有连接或新建连接。新会话的项目菜单也显示「远程设备」。
- 本机 WSL 自动列出并选中唯一可用的用户发行版 `Ubuntu-22.04`。刷新后仍可以选择；Docker Desktop 内部发行版不出现在 WSL 项目列表。[WSL 截图](remote-workspace-evidence/18-local-wsl.png)
- 本机 Docker Desktop context 不可达时，DEV 自动选择实际可用的 Ubuntu WSL Docker Engine。验证能选择本机容器，已配置的企业版远端 context 仍在引擎选项内。[本机 Docker 截图](remote-workspace-evidence/19-local-docker.png)
- 打开本机隔离 Docker 测试项目后，设备出现在「已连接」，已有离线记录继续显示在「未连接」。用设备名搜索可筛选列表。点击断开后，该记录即时移到「未连接」，点击连接后能回填容器和项目路径。[设备列表截图](remote-workspace-evidence/17-remote-device-tabs.png)

### 企业版实际连接、设备详情与兼容性

- 在 Windows DEV 通过 `onework-intranet-dev` 连接企业版正在运行的 `one-work-app-1`，选中项目目录 `/app`。容器运行 glibc 2.41。首次连接使用应用的下载校验、安装、启动与打开流程，在容器用户目录部署独立的工作区 Core，企业版容器继续保持健康。
- 独立工作区窗口完成登录，项目选择器显示 `app`。使用工作区会话的认证和 CSRF 标头调用目录接口，返回 HTTP 200 并读到 7 个目录条目。验收只读取项目内容，保留 DEV 和远程工作区窗口供查看。[企业版项目窗口](remote-workspace-evidence/21-enterprise-docker-project.png)
- 已连接设备可展开查看项目和最近连接日志。未连接区直接显示路径、失败原因和连接、编辑、移除操作，日志单独展开。实际验证绿色已连接、红色连接失败和黄色未完成；编辑保存可保留原有失败记录，移除通过测试记录和确认按钮复验。[企业版设备详情](remote-workspace-evidence/20-enterprise-device-connected.png) · [未连接记录](remote-workspace-evidence/24-unconnected-devices.png)
- glibc 2.28 的公网 SSH 主机仍会在下载前被标为不兼容。DEV 显示 Linux x86-64 需要 glibc 2.35+，并提示连接兼容发行版或挂载项目的兼容容器。已复测实际失败原因出现在设备记录和日志里。日志仅记录时间、阶段和结果。[兼容性提示](remote-workspace-evidence/22-compatibility-failure.png)
- Docker 引擎选择框的搜索输入关闭拼写检查，聚焦仅保留外层焦点环。无匹配项时显示一行提示。[下拉框回归](remote-workspace-evidence/23-docker-picker-focus.png)

### 设备页布局回归

- 重新加载设备页时，已连接和未连接设备都只显示摘要。展开才显示项目操作与日志入口。连接使用主按钮，编辑和移除通过「更多」菜单访问。收起设备后再次展开，日志仍需主动打开。[默认收起](remote-workspace-evidence/25-remote-devices-collapsed.png)
- 设备页上限为 832 CSS px。操作区按设备面板实际宽度换行，窄窗口标签栏保留频道名称及入口。验证 360、390、480、630、786、970 和 1340 CSS px 宽度下，按钮和状态文字均在可视横向范围内。[窄窗口与深色主题](remote-workspace-evidence/26-remote-devices-narrow.png)
- 页首说明补充了连接类型、打开项目以及查看状态、日志的用途。「新建连接」的加号与文字使用同一前景色。按默认深色、赛博蓝、火山、森林、极光、月光的顺序，图标与按钮底色的对比度分别为 12.63:1、14.52:1、15.49:1、14.06:1、14.73:1、17.44:1。

## 测试环境

- 客户端使用 Windows 上实际构建并启动的 ONE WORK 桌面端。功能验证从项目菜单或设置页进入；独立工作区窗口的文件和会话由目标端 Dream Core 处理。
- 目标使用隔离的 Ubuntu SSH 测试账号、Ubuntu 22.04 WSL 发行版和 Linux Docker 容器。Docker 使用 WSL 内运行的真实 Docker Engine，Windows 验收进程通过临时 CLI 转发访问。截图中的账号、目录、端口和文件均为验收数据。
- 远端运行版本为 Dream Core v0.1.109。任务存续使用本地编写的确定性 ACP 测试代理，通过真正的 Core 和 SSH 执行 Linux 命令，读取实际文件与持久化消息。

## 主题与界面

连接窗口采用 ONE WORK 标准弹窗。标题、表单、保存记录和错误提示使用应用的语义颜色及应用字体。鼠标和键盘用同一组控件，标题通过无障碍名称关联到弹窗。

从侧栏逐个点击桌面端当前可选的六套配色，并检查实际生效的配色标识。对比度记录取自 Chromium 的计算样式，检查说明文字与弹窗背景、输入文字与输入背景、选中工作区文字与选中背景。

| 桌面配色 | 实际截图                                                  |
| -------- | --------------------------------------------------------- |
| 默认深色 | [默认深色](remote-workspace-evidence/01-default-dark.png) |
| 赛博蓝   | [赛博蓝](remote-workspace-evidence/02-cyber-blue.png)     |
| 火山     | [火山](remote-workspace-evidence/03-volcanic.png)         |
| 森林     | [森林](remote-workspace-evidence/04-deep-forest.png)      |
| 极光     | [极光](remote-workspace-evidence/05-aurora.png)           |
| 月光     | [月光](remote-workspace-evidence/06-moonlight.png)        |

对比度原始记录见 [contrast.json](remote-workspace-evidence/contrast.json)。错误状态见 [SSH 密码错误](remote-workspace-evidence/07-password-error.png)，远程任务输出见 [断开后任务结果](remote-workspace-evidence/09-remote-task.png)。

默认应用字号为 14px。在外观设置调至 22px，再将测试视口缩至 545 × 670，确认表单正文滚动、没有水平溢出，底部按钮仍在视口内。用 Tab 检查焦点留在弹窗内，用 Escape 关闭。见 [最大字号与窄窗口](remote-workspace-evidence/08-large-font-narrow.png)。

## 功能复测

| 场景               | 实际操作和断言                                                                                         | 结果 |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ---- |
| 从会话和设置进入   | 从会话项目菜单进入连接窗口，再从「设置 → 远程连接」打开同一界面                                        | 通过 |
| SSH 私钥           | 输入真实测试服务器、非默认端口和私钥路径，确认能读取 Linux 端的专用文件                                | 通过 |
| Windows 文件选择器 | 点击「浏览」，在系统对话框选中测试私钥，核对完整路径回填                                               | 通过 |
| SSH config 别名    | 输入临时 OpenSSH 别名，端口和私钥留空，按 Enter 后确认读取目标文件                                     | 通过 |
| SSH 密码           | 先输错误密码并确认拒绝提示，再输正确密码并读取目标文件，核对连接记录里没有密码                         | 通过 |
| 未信任主机         | 对同一测试服务使用未加入信任库的主机名，确认客户端拒绝认证                                             | 通过 |
| WSL                | 在 Windows 选择 Ubuntu 22.04，核对发行版内的独有文件                                                   | 通过 |
| Docker             | 连接真实 Linux 容器，核对容器内的独有文件                                                              | 通过 |
| Core 首次安装      | 用没有安装 Core 的账号连接，确认依次完成识别、分段下载及校验、安装、启动和打开工作区，最后读取目标文件 | 通过 |
| 保存与移除连接     | 重复连接同一目标，确认只有一条记录；移除一个取消的连接，核对其余记录仍可用                             | 通过 |
| 取消建立连接       | 连接会一直等待的测试 SSH 握手，点击取消，确认输入恢复且没有错误提示                                    | 通过 |
| 远端文件读写和隔离 | 创建远程会话并写入文件，确认 Linux 上内容变化，Windows 上同名测试文件保持原样                          | 通过 |
| 主动断开与手动重连 | 从已保存的记录断开和重新打开，确认密码连接要求重新输入，原远端会话仍存在                               | 通过 |
| 自动重连           | 终止当前测试 SSH 的转发进程，观察原 WebSocket 断开并恢复对同一认证窗口的访问                           | 通过 |
| 任务在断开后继续   | 通过 ACP 启动写入测试文件的 Linux 命令，确认正在运行时断开，待命令结束后重连并读取输出                 | 通过 |

## 复现

1. 构建并启动 Windows 版 ONE WORK。打开一个新会话，从项目菜单进入「连接远程工作区」。
2. 使用拥有访问权限的测试 SSH 账号或本地 WSL、Docker 环境。分别核对远端独有文件、本地同名文件和保存记录；临时 SSH 密码只在验收进程内使用。
3. 关闭弹窗，在侧栏点击一套配色，再打开弹窗。六套依次执行；用外观设置调整应用字号，检查按钮是否仍可点击。
4. 变更 SSH 密码或主机信任时使用一次性测试配置。自动重连验收只终止该会话的测试转发进程。

代码侧验证通过 TypeScript 类型检查、Electron 构建及 38 项相关 Vitest 测试。本记录覆盖 Windows 桌面端和 x86_64 Linux 测试目标。macOS、ARM64、Windows Docker Desktop 原生链路和正式安装包需要单独验收。
