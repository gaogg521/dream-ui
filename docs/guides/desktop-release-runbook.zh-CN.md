# 桌面端出包手册（Windows / macOS）

> 出安装包前先读这一页。打包脚本开头会自动跑预检（`scripts/preflight-package.js`），
> 不通过直接中止——但预检只能拦它认识的坑，顺序和原因在这里。

## 统一发布入口与断点续跑

以后正式发布使用 `scripts/release/release.py`。它接管已冻结候选的检查、分平台产物下载、严格整理、包内核验、双 COS 发布、远程资源、官网双节点上线、公开回读和发布记录提交。**准备阶段仍须先完成源码提交、新 Core 发布、两个 Core 版本字段与客户端版本更新，以及对应 CI 构建**；入口不会擅自发布另一个 Core 版本。

本地需要 Python 3.9+、Node.js、Git Bash、已认证的 `gh`、AWS CLI、SSH/SCP、curl、7-Zip，以及可运行 `Get-AuthenticodeSignature` 的 PowerShell（优先使用 PowerShell 7）。只用项目已有的 `js-yaml`，不另外安装 Python YAML 依赖。官网继续使用主工作区及现有 SSH 配置/私有连接模块，不把凭据写入计划或仓库。

1. 冻结 UI/Core/engine/website 四个仓库的完整 SHA；全部须在各自已推送的 main 上。Core 必须等于正式 tag，Cargo.lock 必须固定所选引擎。客户端同时校验 `version`、`dreamcoreVersion` 和 `dreamcoreMinimumVersion`。UI 构建后若仅增加 `docs/guides/*.md`，可以记录实际 CI SHA；其他差异会阻止复用旧构建。
2. 填入本次 Core 构建、Core 测试、客户端构建三个真实 run ID，以及当前源码的完整 Vitest 文件/用例/既有跳过数。Core 测试须覆盖普通版、企业版、Clippy、格式、迁移与安全检查；客户端须覆盖质量检查和全部五平台，任何必需 job 缺失、跳过、失败或 SHA 不符都会中止。

```powershell
$releaseVersion = (Get-Content package.json -Raw | ConvertFrom-Json).version
$workDir = "D:/release/onework-$releaseVersion"
$plan = "$workDir/release.local.json"
$stateRoot = 'D:/release/onework-publish-state'
python scripts/release/release.py init --work-dir $workDir --output $plan `
  --website D:/website/1onework --record-repo D:/dream/dream-en `
  --sevenzip $sevenZipPath --site-connector D:/game/scripts/prod_ssh.py `
  --core-build $coreBuildRun --core-tests $coreTestRun --client-build $clientBuildRun `
  --test-files $expectedFiles --tests $expectedTests --skipped $expectedSkipped
python scripts/release/release.py $plan --state-dir $stateRoot --check-only
```

`init` 只读取真实仓库/CI 并生成本地计划，不上传。若主站使用普通 SSH 别名，用 `--site-43-ssh <别名>` 替代 `--site-connector`。另一台默认 `onework-62`，可用 `--site-62-ssh` 调整。计划中的阶段命令可以适配环境，但不能删除必需阶段、平台、报告或远端完成探针。

`--check-only` 会运行预检、独立全量回归、按平台下载、整理和安装包核验，报告状态为 `checks-passed`，不切换更新清单或部署网站。回归 JSON 必须是本次新生成、总数完整且无失败；worker 启动错误不会当成通过。禁止继承 `DREAM_SKIP_PREFLIGHT` 和本地 Core 打包覆盖变量。Rust 构建/测试仍不得与 Vitest 并发。

3. 已有核验后的安装包后，可自动生成官网五个平台的版本与真实大小，并同步中英文正式更新说明：

```powershell
python scripts/release/website.py prepare $plan --output "$workDir/website-prepared.json"
# 在官网主工作区运行 npm run build；审阅生成的翻译、文档和元数据，提交并推送所属变更。
python scripts/release/release.py refresh-website $plan
```

网站构建会生成带时间戳的源元数据，因此须在冻结官网最终 SHA 前完成完整 `npm run build`。发布阶段只对已冻结来源运行 Vite，避免构建中再改源码。`refresh-website` 只更新已提交的官网 SHA，并核对五个下载版本与大小；UI/Core/engine 不变时，先前通过的客户端回归和包检查可以复用。

4. 设置既有环境凭据后执行完整发布。新桶使用 `ONEWORK_COS_ACCESS_KEY_ID` / `ONEWORK_COS_SECRET_ACCESS_KEY`；旧桶可以用现有 `AWS_*`，也可以设置 `COS_ALLOC_URL`、`COS_ALLOC_SIGN_KEY`、`COS_ALLOC_TOKEN`，由入口在每次待执行上传前换取短期凭据。不要把密钥放进 argv、JSON 计划或日志。

```powershell
python scripts/release/release.py $plan --state-dir $stateRoot
# 中断或失败后，修复原因，再执行同一条命令。不要换状态目录。
python scripts/release/release.py $plan --state-dir $stateRoot --status
```

状态根目录固定用于同一组生产目标，以独占锁阻止并发发布；证据按版本隔离在 `<stateRoot>/<version>/`。状态原子落盘，失败和中断不会生成通过记录。正常中断/超时会停止该阶段的子进程树；硬终止后若旧子进程仍存活，会拒绝竞争执行。`--status` 可在发布运行时查看断点。不要手工把失败状态改成 passed；状态损坏会中止，应保留证据后排查。

### 复用规则与发布顺序

- 检查结果绑定源码、执行命令、工具版本、相关环境摘要、实现脚本哈希、输入文件和输出证据。源码/产物/目标改变，证据缺失或被修改，都会使对应记录失效。安装包核验记录有效期为一小时；凭据轮换不使已完成的内容校验失效。日志会遮蔽已知环境密钥，临时凭据响应从不进入日志。
- 每个平台独立下载、每个 COS 对象独立上传/公开哈希核验、每个官网节点独立部署。已完成的平台或桶不会因另一个失败而全部重做。GitHub 下载仅续传经严格 `206 Content-Range` 验证的分段，完整大小和官方 SHA-256 匹配后才替换解包目录；旧目录保留备份，外层 artifact ZIP 不放进安装文件目录。
- 安装包核验覆盖五类更新清单的 SHA-512、兼容 `path`/`sha512`、七个安装/更新文件、四个 blockmap、五个远程归档。Windows 验证安装器/主程序/Core 的签名、时间戳与签发主体，并与官方 Core 编译内容比较；还会从实际安装包提取完整运行资源并执行安装契约验证，不能漏掉 Node、Claude、Codex/ACP 等资源。Mac 检查架构、签名封印、公证票据、Core 编译节；Linux 检查架构、版本、manifest 与官方 Core 字节。
- 先上传并实际公开下载核验所有安装文件，再验证两台远程资源节点，最后发布版本目录及五类根更新清单。每次开始和推广前都检查**全部十个线上根清单**，已有更高版本时拒绝旧计划回退。公开对象的缓存只有在最新 HEAD 的 ETag、Last-Modified、大小均与已核验对象相同时才复用；不可靠或变化的远端标识会重新实际下载核验。
- 远程资源批次绑定版本、五个归档哈希、接收端/客户端实现和两个目标。接收端新增只读 `verify` 动作，逐个检查全部预期文件的内容与路径（不只检查 JS/CSS 样本），回执必须匹配数字 schema、版本、整批文件摘要和实际接收脚本 SHA-256；仅退出码为 0 不足以复用。复用时仍检查接收端和实际 HTTP 服务。五份清单共享整批成功记录，不再重复传输/安装同一批归档。已存在完整资源也可经只读核验直接接纳。旧接收端不支持 verify 时会安全回退到原安装校验，绝不会因本地标记直接放行。
- 官网发布前核对所有版本及真实大小，按节点备份并部署；对两个域名、两个节点的入口页面及 JS/CSS 实际回读。最后生成并推送独立文档仓库的发布记录，核对远端 HEAD，才输出 `RELEASE VERIFIED` 和 `report.json` 的 `status: passed`。失败报告、`checks-passed`、单独 CI 成功都不代表已经完成发布。

接收端代码位于 `scripts/release/install_tunnel_assets.py`，通过现有受限密钥执行的 Python 接收脚本需同步升级以启用只读复用。它只增加 verify 动作，原 check/install 协议继续兼容；不扩大为任意 SSH 命令。旧单文件发布入口也已接入断点状态，`ONEWORK_RELEASE_STATE_DIR` 可指向统一入口的版本证据目录以共享远程资源记录。

2026-12-05 已将该只读协议同步到两台接收端，升级前核对原文件哈希并保留备份。真实 3.0.21 资源连续执行五次清单门禁：首次只读核验并接纳现有整批资源，其后四次复用，未传输或重新安装归档。Linux 隔离目录的 15 项资源测试全部通过；本地发布编排测试覆盖两桶部分失败续跑、检查失效、下载截断/416/错误范围、过期缓存、错误回执、旧接收端回退、网站部分部署与回退阻止等场景。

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
