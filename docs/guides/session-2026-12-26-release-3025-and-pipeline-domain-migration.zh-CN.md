# 3.0.25 发版全记录与统一发布入口使用经验（2026-12-25 → 12-26）

> 3.0.24（2026-12-19）与 3.0.25（2026-12-26）两轮发版走完后的经验沉淀。**下一轮发版的 AI
> 从这里开始**：§二 是现行标准流程（统一入口 `scripts/release/release.py`），§三 是这两轮真实
> 踩坑实录，§四 是官网域名迁移的决策与流水线对齐（改变了验证口径），§五 是十条军规。
> 权威手册仍是 [packaging-release-playbook.zh-CN.md](./packaging-release-playbook.zh-CN.md)
> （§1.8 是本轮新坑）与 [desktop-release-runbook.zh-CN.md](./desktop-release-runbook.zh-CN.md)。

## 一、版本坐标

| 项                | 3.0.24                                         | 3.0.25                                       |
| ----------------- | ---------------------------------------------- | -------------------------------------------- |
| 发版日期          | 2026-12-19                                     | **2026-12-26（最后一条构建腿完成日）**       |
| dream-ui 发版提交 | `6c6fc3ec`（notes `eabc9a3c`）                 | `916e4053`                                   |
| Core              | v0.1.114（`c406085`）                          | v0.1.115（`ce7524f`，PR#48）                 |
| engine            | `d22eaa5`                                      | `d22eaa5`（无新提交）                        |
| 五平台构建 run    | `50319926448`                                  | `51810610865`                                |
| 本地回归计数      | 770 文件 / 7132 项 / 10 跳过                   | 772 文件 / 7149 项 / 10 跳过（0 失败）       |
| 官网              | `683f838`→`c2314fb`（日期修正）                | `12fe92e`                                    |
| 发布记录          | `dream-en/docs/release-record-3.0.24.zh-CN.md` | `…3.0.25.zh-CN.md`（e49b2cf + 补记 bb84211） |
| 终态              | `RELEASE VERIFIED 3.0.24 44 public objects`    | `RELEASE VERIFIED 3.0.25 44 public objects`  |

## 二、现行标准流程（统一入口 release.py，照此走）

老手册的 S0–S7 手动流程已被 `scripts/release/release.py` 取代（+`release_objects/release_state/
verify_packages/website/download_artifact/tunnel_assets`）。它接管冻结检查、分平台下载、严格整理、
包内核验、双 COS 发布、remote-ui 双 NGINX、官网双节点部署与公开回读、发布记录提交。**准备阶段
（源码提交、Core 发版、两个 Core 版本字段与客户端版本、对应 CI 构建）仍须先做完。**

1. **前置（Core 先发）**：dream-engine 若有新提交 → dream-core `cargo update -p dream-engine-agent
-p dream-engine-providers -p dream-engine-types` 先提交；**dream-core main CI 必须亲眼确认全绿**
   （打包预检不查 CI 状态，红着也能打出包；3.0.25 前夜 brand_residue 红就是当场修的 `bd17f6e`）。
   合 release-please PR（它**自动派发且只派发一个 Release run**——3.0.24 的「双 run」是当时又手动
   dispatch 了一次，勿重复触发），等 `gh release view v<X> --json assets` 出齐 **8 个资产**
   （6 平台包 + 2 checksums；glibc-2.28 的校验在 compatibility 文件里）。
2. **钉版三件套**：① 关键修复提交 `merge-base --is-ancestor <tag>`；② 下载的平台包对 checksums
   算 SHA-256；③ 解包后 grep 生产代码独有的 tracing/错误文案（**别拿 commit 标题当 grep 串**——
   那不在二进制里；对照串验证手段有效）。
3. **客户端发版提交**：`version` + `dreamcoreVersion` + `dreamcoreMinimumVersion`（打包期护栏，
   两处一起抬）+ `docs/release-notes/<ver>.json`（zh/en × 单机/企业；en 零汉字；结构校验
   `python -c` 正则即可）一个 commit 推 main。
4. **dispatch**：`gh workflow run build-manual.yml -f platform=all -f installers_only=false
-f sign_windows_release=true`。**macos-arm64 因 GitHub 托管容量排队 ~15 分钟后被 cancel
   （annotation: not acquired by Runner）是常态**——run 结束后 `gh run rerun <id> --failed`
   直到拿到 runner（运行中的 run 不能 rerun）。
5. **本地全量回归取计数**（CI 构建期间并行跑，无本地 Rust 即可）：
   `node node_modules/vitest/vitest.mjs run --maxWorkers=4 --reporter=dot --reporter=json
--outputFile=<work>/vitest-counts.json`（~7 分钟）。计数喂给 init 的 test-files/tests/skipped。
6. **init 冻结计划**：`release.py init --work-dir … --output release.local.json --website
D:/website/1onework --record-repo D:/dream/dream-en --sevenzip "C:/Program Files/7-Zip/7z.exe"
--site-connector D:/game/scripts/prod_ssh.py --core-build <release run> --core-tests <CI run>
--client-build <client run> --test-files N --tests N --skipped N`。
   - core-tests 的 CI run 必须**7 个 job 全 success**（含 Security Audit；skip 不行）；
   - **init 前确认所有仓已 pull 到最新**（并行会话推进过 core 的话，计划会冻结旧 HEAD，
     verify_sources 报「not the current pushed main」——删计划重新 init，零成本）。
7. **--check-only**：预检 + 全量回归 + 五制品 digest 下载 + 整理 + 包内核验（Windows 签名/
   嵌套载荷/Core 对照+安装契约、mac 签名封印+公证票据+架构、deb 架构+Core 字节），~15 分钟。
   输出 `CHECKS VERIFIED` 才算过。
8. **官网**：`website.py prepare <plan> --output …`（改 site.config.js 四钉+五尺寸+changelog.js）
   → 主工作区 `npm run build`（prebuild 会顺手改 screens-version 戳与 en.json，一并提交）→
   手补公证注释版本号与字节数史注释 → commit + **立即 push** → `release.py refresh-website <plan>`
   （只刷新官网 SHA，其余检查复用）。
9. **完整发布**：凭据与发布**同一次 Bash 调用**（旧桶 feishu.txt L56 BASEURL 全角冒号尾补
   `/oapi/qcloud/alloc` + L57/L58；新桶 L179/180；43 的 SSH 凭据在 `D:/game/scripts/deploy.local.env`
   自动加载；62 走 ssh 别名 `onework-62`）。`release.py <plan> --state-dir D:/release/onework-publish-state`。
   中断/失败后**修原因、原命令续跑，不要换状态目录**（失败步重试、已过步凭指纹 REUSE）。
   成功输出 `RELEASE VERIFIED <ver> 44 public objects`，发布记录自动写 `docs/release-record-<ver>.zh-CN.md`
   并推 dream-en。
10. **终验独立做**：两桶 10 份根清单 `version:` 全对、官网双节点 `--resolve` 回读 main chunk 与四钉、
    report.json `status: passed`、五仓 clean。

## 三、本轮踩坑实录（症状 → 真因 → 处置）

| #   | 症状                                                                                                   | 真因                                                                                                                                                                                                                                                                                       | 处置                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | dream-core main CI 红：`no_unmarked_pre_rebrand_brand_names` 抓到 `factory/acp.rs` 的 `aionui-browser` | ec99f33 往 `matches!` 里带了 legacy 别名没配 deliberateness 注释（d2076ac 修过 session_mcp.rs 同款）                                                                                                                                                                                       | 补 legacy 注释不改行为；**凡在 matches!/比较里引用 `aionui-browser` 必须配 legacy 注释**                                                                    |
| 2   | macos-arm64 job 排队 ~15 分钟被 cancel（`not acquired by Runner of type hosted`）                      | GitHub 托管 macOS arm64 容量紧张，两轮发版都复现                                                                                                                                                                                                                                           | run 结束后 `gh run rerun --failed` 重复到拿到 runner；运行中不能 rerun                                                                                      |
| 3   | 完整发布中途新桶 778MB exe 报 `NoSuchUpload`                                                           | COS 分片上传会话被中断（瞬时）                                                                                                                                                                                                                                                             | **原命令断点续跑即过**；不要换状态目录                                                                                                                      |
| 4   | init 后 verify_sources 报「Frozen source is not the current pushed main」                              | init 时本地 dream-core 还在 bd17f6e，并行会话合了 PR#48 推进到 ce7524f                                                                                                                                                                                                                     | 先 pull 各仓再重新 init                                                                                                                                     |
| 5   | 官网验证卡死：`work.1oneclaw.com`@62 概率性 RST（exit 35/56）                                          | **域名被平台级 SNI 拦截**（备案相关执法）。判据链：TCP 三次握手正常 → ClientHello 后 RST → 概率性放行（1/4~4/10）→ 同服务器 `1work.vip`/`sec.1work.vip` 4/4 全通 → 本机+43 双观测点复现 → 主机侧干净（回环 200、YJ 封禁集不含探测 IP）→ 冷却 30 分钟无效。**验证的连发握手本身会维持触发** | 用户拍板域名退役 → 验证收窄到 `1work.vip`（见 §四）；排障时低频探测（30 分钟一轮），勿高频连发                                                              |
| 6   | 改完验证器重跑，regression 红：Python 契约测试断言旧双域名                                             | `tests/integration/release/test_pipeline.py` 的 fixture 钉着计划 schema                                                                                                                                                                                                                    | 同步改测试；**release-please 的 Python 测试钉着验证器契约，改校验必须一起改**（37 例全绿再跑）                                                              |
| 7   | verify_sources 报「Build source differs by more than release documentation/tooling: ui」               | 修验证器/其测试后，ciCommit..HEAD 的 diff 出现 `tests/` 路径，豁免清单没覆盖                                                                                                                                                                                                               | 豁免清单补 `tests/`（`bd71fcae`）——与 scripts/ 同理不进安装包；\_shipped 代码仍必须匹配构建 SHA                                                             |
| 8   | 修验证器后阶段全重跑会不会重传几 GB？                                                                  | `upload:`/`public:` 检查点的 identity 只含 release_objects.py 哈希与对象内容哈希                                                                                                                                                                                                           | **不重传**（REUSE）；只有 phase 级（preflight/regression/artifacts/prepareAssets/packageVerification/website\*）按新 implementation 指纹重跑，合计 ~20 分钟 |

## 四、官网域名迁移决策（2026-12-26 用户拍板）

**`work.1oneclaw.com` 已退役，官网只认 `1work.vip`。** 对流水线的影响与四处改动：

| 提交       | 内容                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| `789db79e` | `release.py load_plan` 与 `website.py settings` 的 domains 校验收窄到 `{"1work.vip"}`；init 默认值同步 |
| `48f4fdf9` | Python 契约测试 fixture 对齐（见坑 #6）                                                                |
| `bd71fcae` | verify_sources 豁免清单补 `tests/`（见坑 #7）                                                          |
| `e9a99d3e` | 手册 §1.8 固化本轮全部新坑                                                                             |

- 验证强度不变：两节点 × 单域名 × index/docs/updates + 全部 assets 逐字节 sha256——只是把已弃用
  域名从验收目标移除，不是弱化门禁。
- 两台节点 nginx 里旧域名的 server 块保留无害（不再解析）；62 对旧域名的拦截与发布无关。
- **§1.6.4 的旧验收写法 `curl --resolve work.1oneclaw.com:443:62.234.93.202` 已失效**，改用
  `--resolve 1work.vip:443:62.234.93.202`（python urllib 直连 IP 会 SNI 报错，用 curl --resolve）。
- 桌面端/WebUI 的旧域名引用（如有）属产品侧迁移，与发版流水线无关。

## 五、给执行发版的 AI 的十条军规

1. **先亲眼确认 dream-core main CI 全绿再合 release PR**——打包预检不查 CI 状态；brand_residue
   对 legacy 品牌名的标记要求随时会咬新代码。
2. **dispatch 前确认 Release 的 8 资产全部发布**（tag 出来 ≠ 资产就绪）；release-please 自动派发单 run，勿手动重复触发。
3. **发版日期 = 最后一条构建腿完成日**（跨午夜按完成日）——notes JSON、官网 changelog、sidecar、
   发版记录标题四处一致；改日期要三处同改（JSON+双桶 sidecar 重传、官网 changelog 重建部署双节点）。
4. **macos-arm64 容量取消就 rerun，别慌也别改 workflow**；linux 双腿先绿先下载预热（download_artifact.py
   的 --cache 与 release.py 同一路径，release.py 会直接命中）。
5. **本地 vitest 与本地 Rust 严格不同时跑**；CI 构建是远端的，可与本地 vitest 并行。
6. **init 前各仓 pull 到最新**；计划冻结后源码 HEAD 若再变，走「修验证器豁免」路径而不是重新构建五平台。
7. **凭据与发布同一次 Bash 调用**；凭据绝不进 argv/计划/日志（release.py 自带脱敏，但别依赖它兜底）。
8. **发布失败修原因后原命令续跑**；状态目录是证据链，永不换、永不手工改状态。
9. **官网验证只认 `1work.vip`**；62 上排障用回环 SSH 逐字节校验做部署证据，公网验收用 curl --resolve。
10. **终验不看文案看 URL**：10 份根清单、44 对象 HEAD/字节、双节点四钉、report.json passed、五仓 clean——
    一项一项自己跑，别引用上一个会话的结论。

## 六、相关文档

- 权威手册：[packaging-release-playbook.zh-CN.md](./packaging-release-playbook.zh-CN.md)（§1.8 本轮新坑）、[desktop-release-runbook.zh-CN.md](./desktop-release-runbook.zh-CN.md)
- 上一轮交接：[session-2026-12-18-post-3023-changes-and-release-checklist.zh-CN.md](./session-2026-12-18-post-3023-changes-and-release-checklist.zh-CN.md)（其中的打包清单已被 3.0.24/3.0.25 消费）
- 3.0.25 发版记录：`dream-en/docs/release-record-3.0.25.zh-CN.md`（含域名迁移补记）
- 3.0.24 发版记录：`dream-en/docs/release-record-3.0.24.zh-CN.md`（含域名双线补记）
