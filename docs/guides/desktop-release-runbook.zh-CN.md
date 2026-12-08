# 桌面端出包手册（Windows / macOS）

> 出安装包前先读这一页。打包脚本开头会自动跑预检（`scripts/preflight-package.js`），
> 不通过直接中止——但预检只能拦它认识的坑，顺序和原因在这里。

## 远程 WebUI 静态资源随发布自动同步

桌面打包成功后，`scripts/build-with-builder.js` 会从已生成的 `app.asar` 提取 renderer assets，
在安装包输出目录产生 `remote-ui-<版本>-<平台>-<架构>.tar.gz`，包含逐文件 SHA-256 清单。
CI 会把该资源包与安装包一起上传为构建产物，`prepare-release-assets.sh` 会把它带入发布目录。

GitHub 的 `Publish Release to COS` 和本地的 `scripts/publish-cos-release-asset.sh`
都会在更新清单 `latest*.yml` 上传前同步两台 NGINX。版本或文件校验失败、任一节点不可达时，
更新清单发布会停止，修复后重试原命令即可。已有平台构建缺少资源包时，需用包含此流程的代码重建。
GitHub Release 的 `Distribute Release Assets` 分发入口也已接入同一同步步骤。

两台入口固定从 `/opt/onework-static/shared/assets/` 读取静态资源，部署只追加，旧版本文件持续保留。
同名文件内容冲突会阻止部署。缺失文件继续回退桌面隧道。
GitHub 使用 `ONEWORK_STATIC_SSH_PRIVATE_KEY` secret，本地默认使用 `~/.ssh/onework_static`，
也可通过 `ONEWORK_STATIC_SSH_KEY` 指定密钥。接收端仅接受专用密钥的资源校验和安装动作。

可用 `python scripts/release/tunnel_assets.py deploy <发布目录> <版本> --dry-run` 验证资源包，
省略 `--dry-run` 会同步并从两台 NGINX 实际下载关键 JS/CSS 校验内容。
资源同步成功后仍须用真实公网链接验证登录后操作，境外手机实机也需独立验收。

## 1. 安装包由哪几部分拼成

| 部分                          | 来源                                                                                    | 会悄悄过期的方式                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 前端（renderer/main/preload） | **本地这份 dream-ui 检出**，打包时现编                                                  | 本地有没提交/没推送的改动 → 包里的代码 GitHub 上找不到                        |
| dreamcore（后端）             | **下载** dream-core 的 GitHub Release，版本由 `package.json` 的 `dreamcoreVersion` 固定 | dream-core main 往前走了，但没发版或没改 pin → 包里是旧后端，**不报任何错**   |
| dream-engine（引擎）          | 编进 dreamcore，由 dream-core 的 `Cargo.lock` 固定                                      | 引擎推了新提交，但 dream-core 没 `cargo update` → 新引擎不在任何 dreamcore 里 |
| hub 资源                      | 打包时 `scripts/prepareHubResources.js` 下载                                            | —                                                                             |

最容易漏的是第二行：**本地 dev 跑的是你自己编的 dreamcore，打包却去下载 pin 住的版本**，dev 里验证通过的后端改动，进不了安装包。

## 2. 出包顺序

1. 三个仓库的改动都已提交并推送（dream-engine → dream-core → dream-ui）。
2. 改过 dream-engine：在 dream-core 里 `cargo update -p dream-engine-agent`，提交推送。
3. 改过 dream-core（含第 2 步）：发 dreamcore 新版本
   1. 等 dream-core main 的 CI 全绿；
   2. 合并 release-please 自动开的 `chore(main): release 0.1.x` PR（它分支上的 CI 显示 `action_required`/`failure` 是正常的——机器人开的 PR 需要人工批准才跑，从没真正跑过代码；以 main 上的 CI 为准）；
   3. **先检查 Release 工作流是否已自动派发**：当前 release-please 已主动派发 Release，v0.1.109 的构建为 `47462952718`。已有对应 tag 的运行时等待它完成，不要重复触发；仅在确认没有运行时手动执行 `gh workflow run release.yml -f tag_name=v0.1.x`；
   4. 等 5 个平台产物都上传（Windows x64 zip、macOS arm64/x64、Linux x64/arm64）。macOS 托管 runner 偶尔没容量，任务会在「not acquired by Runner」后被取消、上传步骤跳过——`gh run rerun <id> --failed` 重跑即可。
4. dream-ui 把 `dreamcoreVersion` 改成新 tag。改之前**下载一次并在二进制里查本次改动独有的字符串**（日志文案、提示词片段），不要只信版本号。
5. 打包：`bun run build-win:x64` / `bun run build-mac` 等。预检会先跑。

## 3. 预检查什么

| 检查                                                                                                                                               | 失败时                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| dream-ui 有未提交 / 未推送的改动（CI 上跳过）                                                                                                      | FAIL                         |
| pin 住的 dreamcore 版本落后 dream-core main，且差异里有**影响构建的文件**（`crates/`、`Cargo.toml`、`Cargo.lock`、`.cargo/`；测试、文档、CI 不算） | FAIL，列出缺的提交           |
| pin 住的 Release 里缺本次要打的平台/架构的二进制                                                                                                   | FAIL                         |
| `dreamcoreVersion` 没设（会退化成「最新版」，不可复现）                                                                                            | FAIL                         |
| 用 `DREAM_BACKEND_LOCAL_PATH` / `DREAM_BACKEND_RUN_ID` 打包                                                                                        | warn：这种包不可复现，别发布 |
| dream-engine main 有源码改动不在 dream-core 的 pin 里                                                                                              | warn                         |
| dream-core pin 的引擎提交不在引擎 main 上（历史被改写）                                                                                            | FAIL                         |

查 GitHub 失败（断网、限流）也算 FAIL——查不了就不知道后端是不是新的。确实知道自己在干什么时，用 `DREAM_SKIP_PREFLIGHT=1` 跳过，并在发版说明/提交信息里写原因。
有 `GH_TOKEN`/`GITHUB_TOKEN` 时会带上，避免匿名 API 限流。

单独运行：`node scripts/preflight-package.js --platform win32 --arch x64`

## 4. 踩过的坑

- **远程连接随桌面端打包**。桌面端与远程运行包共用 `dreamcoreVersion`。正式打包前，同一个 Core GitHub Release 必须具备各平台标准包、Linux x86_64 的 glibc 2.28 兼容包和 `dreamcore-compatibility-checksums.txt`。打包预检会检查兼容资产。兼容包在连接旧版 Linux 时按需下载。发版验收时，在桌面端打开远程设备并确认完成 SSH 连接、启动兼容 Core 和读取真实项目目录。
- **2026-12-07 内置 ACP 适配器升级（发版前必看）**。内置 `claude-agent-acp` 升到 0.115.0、`codex-acp` 升到 2.13.0（dream-core `54ff3b5`，修复 `04b74a9`，记录 `ab5de52`）。这三个提交**尚未进入任何 Core 发布**，所以在新 Core 发布、`dreamcoreVersion` 升级之前，安装包里仍是旧适配器，预检会按 pin 落后拦截。要点：
  - 适配器版本钉在 dream-core `crates/dream-core-runtime/src/acp_tool_runtime/types.rs` 的 `ManagedAcpToolId::version()`，不在 `package.json`。升级时先用 `npm view <包>@<版本> dist.unpackedSize` 估算体积，再改钉、再跑单测 `managed_acp_tool_versions_match_current_pins`。
  - 新适配器要求 Claude Code ≥ 2.1.328。`native_cli` 只在用户版本**严格更高**时替换内置，但用户手填的命令路径指向老 claude 会启动失败，目前无前置检查，只能靠报错。
  - 体积：`managed-resources` 约 1.1G，比 3.0.21 增加约 340MB（`claude.exe` 约 416MB、`codex.exe` 约 417MB，都是上游本体增长，旧版本无残留）。**二进制必须直接内置，不做按需下载**——无翻墙网络的用户会装不上（用户 2026-12-07 明确决定）。可以做的只有包内压缩存储或去掉冗余文件。
  - 真机验证前确认后端路径：`bun run start:multi` 跑的是 `dream-core/target/debug/dreamcore.exe`，不是 bundled 目录。先看进程路径和修改时间，并 `grep -c` 一个新增的独有字符串，否则测的是旧代码。
  - Codex 桥接的 provider `base_url` 必须带 `/v1`，否则请求 `{base}/responses` 上游 404；Claude 桥接带不带都行（带 `/v1` 会被剥离）。启动时的桥接默认逻辑会把指向试用 provider 的配置改回用户自己的 provider，验证时用非试用 provider。
  - dream-ui 的 pre-push 钩子会跑 `oxfmt --check`，它也检查 CLAUDE.md 里的 markdown 表格对齐。往表格里加长行后要先 `npx oxfmt CLAUDE.md`，否则推送失败。
  - 此仓库工作区常有其他会话未提交的改动（例如本手册顶部的"统一发布入口"章节）。提交前先 `git status`，只提交自己的文件或 hunk，别把别人的改动一起推上去。

- **2026-12-05 3.0.21 正式构建核验**。Core v0.1.109 五平台产物已发布，`dreamcoreVersion` 与 `dreamcoreMinimumVersion` 均固定 v0.1.109；引擎固定 95b51a5b。客户端构建 `47466427871` 使用源码 `347381a1`，不使用本地 Core 覆盖。Windows、两个 macOS 和两个 Linux 包均已核对实际内置 Core；签名差异按编译内容对照，不仅查看 manifest。Windows Core 独立回归 10,882 项通过，客户端全量 6,925 项通过，三组此前超时专项共 13 项独立复跑全部通过；没有增加忽略或放宽超时。DEV 默认 debug Core 已重新编译为 0.1.109。用户要求优先完成发布，本次未补做真实模型 UI 回归。完整发布证据与范围见 [3.0.21 发布记录](https://github.com/gaogg521/Dream-En/blob/main/docs/release-record-2026-12-05-3.0.21.zh-CN.md)。

- **2026-11-26 DEV 误加载旧 Core**。启动日志确认 DEV 使用 `resources/bundled-dreamcore/win32-x64/dreamcore.exe`（11 月 23 日构建），因此交付测试再次带入面试记忆。DEV 的本地 `.env` 已持久设置 `DREAM_BACKEND_BIN=../dream-core/target/debug/dreamcore.exe`。后续重启必须核对日志中的实际启动路径。Core 同时补齐中文「不需要记忆／不要召回记忆」等显式退出召回的指令与回归测试。
- **下一版打包门禁**。`package.json` 的 `dreamcoreVersion` 与 `dreamcoreMinimumVersion` 当前均为 `v0.1.109`，版本解析会拒绝继续使用 `v0.1.106` 打包。正式发布需发布包含 `a6c57dc`、`3f19dd5`、`ff242bf`、`6a5cf54` 的 Core，再升级 `dreamcoreVersion` 和客户端版本。明确传入 `DREAM_BACKEND_LOCAL_PATH` 或 `DREAM_BACKEND_LOCAL_BUNDLE_DIR` 可用于本地包验证。该条的本地验证限制已被用户 2026-12-05 明确要求发布新版 Core 和客户端的指令取代。v0.1.109 已包含上述全部修复和本轮依赖安全修复。
- **2026-11-26 真实模型验收**。DEV 新会话 `305cd30c`，模型 `deepseek-flash-vision-latest`。未禁用记忆的普通 Write 交付任务正常生成文件，未出现记忆召回提示；包含 RO3、面试关键词但明确「不需要记忆」的请求也未召回；主动请求「招聘-信息安全岗位面试」记忆时正常召回并回复名称。启动证据 `D:/logs/dev-memory-recall-20261126.log` 确认实际执行 `D:/dream/dream-core/target/debug/dreamcore.exe`。安装包验收仍需在正式 Core 发布和版本固定升级之后进行。

- **2026-11-25 记忆召回修复待随包交付**。Core 修复 `a6c57dc` 和回归测试 `3f19dd5` 已进入 Core main。本地新版 Core 仅用于开发和本地包验证。当时正式客户端固定 `v0.1.106`（现已升级为 `v0.1.109`）。安排正式发布时，先发布包含这两个提交的 Core 构建产物，同时确认该 Core 包含 ff242bf，限定资料范围时跳过召回，协作说明不参与匹配，再更新 `dreamcoreVersion`，并从 Windows 和 macOS 安装包核对内置 Core 版本，验证浏览或只读工具任务不会带入无关记忆。

- **2026-10-08**：提问弹窗的后端转发、侧边栏等待标记修复都在 dream-core main 上，`dreamcoreVersion` 还停在 v0.1.79。dev 里一切正常（dev 用的是本地编的 dreamcore），直接打包会得到「前端有弹窗、后端不发问题」的安装包。预检当场报出 16 个提交。
- **同日**：合并 release PR 后 Release 工作流没自己跑（tag 不触发）；手动触发后两个 macOS 任务没抢到 runner 被取消，Release 页面只有 Windows/Linux 产物。Mac 包若此时打，`prepareDreamcore` 会在中途下载失败。
- 2026-10-07（v0.1.78→v0.1.79）：同类问题，bundled 目录里是本地编的二进制，CI 无法复现。
