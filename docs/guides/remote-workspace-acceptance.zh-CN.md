# 远程工作区验收记录

验收日期为 2026-12-07。记录包含 15 项功能场景、六套桌面配色和最大应用字号下的窄窗口检查。

## 2026-12-08 DEV 回归

在 Windows 的功能分支执行 `bun install --frozen-lockfile` 同步依赖，由 `bun run dev` 启动 Electron。复用的验收数据由 Core v0.1.109 读取，通过 `DREAM_BACKEND_BIN` 指定该版本。确认主进程成功启动，并能从新会话的项目菜单打开远程工作区。

运行环境和认证方式改用文字及选中下划线。保存记录使用平铺列表，选中行以左侧细线标识。使用预置连接记录检查回填，实际切换 SSH、WSL、Docker 和密码、私钥，确认表单随选项更新。在 545 × 670 的视口按 22px 字号检查记录行高度、滚动及底部按钮。保存记录为测试数据。本轮聚焦启动和界面，连接功能的实测结果见下方 2026-12-07 的记录。

[赛博蓝](remote-workspace-evidence/10-flat-cyber-blue.png) · [月光银](remote-workspace-evidence/11-flat-moonlight.png) · [22px 窄窗口](remote-workspace-evidence/12-flat-large-font.png)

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
