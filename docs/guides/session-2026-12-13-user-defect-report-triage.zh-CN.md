# 用户缺陷报告（2026-12-12）逐条核实与修复

**来源**：终端用户在 One Work 3.0.21 / dreamcore 0.1.113 上，按 12-07~12-12 的
`dreamcore.log` 全量统计写的 9 条缺陷报告（B1~B9），每条给了现象、频次、日志原文和
按二进制字符串反推的源码位置。

报告质量很高：**9 条里 7 条属实，频次统计全部对得上代码**。但它自己声明过「源码位置
由二进制调试路径字符串推得，未经阅读源码验证」，而三条的**根因推断是错的**——两条的
真因比报告说的更具体，一条根本不是缺陷。下面逐条给判据。

## 判定总表

| 编号 | 报告的结论                                        | 核实结果                              | 真因所在                                                 |
| ---- | ------------------------------------------------- | ------------------------------------- | -------------------------------------------------------- |
| B1   | 空壳 skill 目录被无限重复加载（2,265 条）         | ✅ 属实                               | `skill_manager/engine.rs`                                |
| B2   | 同一文件夹被重复注册，前端不判重（1,434 次 409）  | ✅ 属实，**根因不是"不判重"**         | `useDeliveryFolders.ts` 只判了一个方向                   |
| B3   | `fs/metadata` 反复探测 + URL 被当路径（1,119 条） | ✅ 属实，**机制已精确定位**           | `deliveryFolders.ts` 正则从 `http**s://**` 的 s 开始匹配 |
| B4   | 钉钉重连缺终止态（Telegram 有，钉钉没有）         | ⚠️ **机制判断错**，但确有缺陷         | 两者都 `break`；真 bug 是 Close 帧导致永久退出           |
| B5   | CLI 子进程 stderr 无差别记为 WARN（81 条）        | ✅ 属实                               | `cli_process/spawn_sdk.rs`                               |
| B6   | 网络错误归类为 `user_llm_provider`（800+ 次）     | ✅ 分类确实错；**"无超时上限"不成立** | `manager/dream_engine/error.rs`                          |
| B7   | provider 空串未兜底 → 400                         | ✅ 属实                               | `factory/dream_engine.rs` + `error.rs`                   |
| B8   | `/api/assistants` 未处理异常 → 500                | ✅ 属实，但是**症状不是病**           | 下游是 810 MB 库的慢查询/故障                            |
| B9   | 微信 poll 自愈震荡仍用 WARN                       | ❌ **不属实**                         | 状态机已经是报告想要的样子                               |

---

## 三条报告推断错了的

### B9 不是缺陷：状态机已经在了

报告说「每次失败都写 WARN」，建议「降为 INFO，仅在 still failing 时升级为 WARN」。

`weixin/plugin.rs` 的实际实现：

```rust
PollLogAction::StartedFailing => warn!(error = %reason, "WeChat poll started failing"),
PollLogAction::StillFailing   => debug!(..., "WeChat poll still failing"),
```

一次掉线只写一条 WARN，连续失败的细节在 debug。报告自己的数据恰好证明了这一点：
`still failing` 计数为 **0**，说明 29 次都是单次失败即恢复，29 条 WARN 对应 29 次独立
掉线——**6 天 29 条不是噪音问题**。未改动。

### B4 的机制判断错了：Telegram 和钉钉都有终止态

报告的判据是字符串池对比——Telegram 有 `stopping poll loop` 字样、钉钉没有，于是推断
「钉钉未真正停止，重新进入循环」。但两边的控制流是**一样**的，都 `break`：

```rust
// telegram/plugin.rs:303
if consecutive_errors >= TELEGRAM_MAX_RECONNECT_ATTEMPTS {
    error!("Telegram max reconnect attempts reached, stopping poll loop");
    break;
}
// dingtalk/plugin.rs:446（修复前）
if consecutive_errors >= MAX_RECONNECT_ATTEMPTS {
    error!("DingTalk max reconnect attempts reached");
    break;
}
```

差的只是日志文案。报告看到「达到上限后还有新的 registration failed」，是因为插件只在
启动/重新启用时才会再起循环（`manager.rs` 的两个 `plugin.start()`），那两次是重启，
不是没停下来。

**但钉钉确实有个更严重的缺陷，报告的数据指向了它而没认出来**：`registered successfully`
六天 37 次。一条常连的 WebSocket 不该注册 37 次。真因是 `connect_and_listen` 对
「对端发来 Close 帧」和「我们自己要停」都返回同一个 `Ok(())`：

```rust
Some(Ok(WsMessage::Close(_))) => { debug!("DingTalk WS received close frame"); return Ok(()); }
...
_ = shutdown_rx.changed() => { debug!("DingTalk WS shutdown during listen"); return Ok(()); }
```

调用方把两者都当成「结束」直接 `break`。钉钉 Stream 的 ticket 有生命周期，到期后服务端
正常关闭 socket——**一条健康连接的正常终结会永久停掉插件**，只留一行 debug，直到进程
重启。已修：返回 `ListenOutcome::{PeerClosed, ShutdownRequested}`，对端关闭就重新注册；
连上 30 秒内就被关的仍计入错误数，让重连上限继续约束不肯保持连接的服务端。

### B6 的「无客户端超时上限」不成立

报告建议「加客户端请求超时上限（如 120s）」，依据是日志里 `elapsed_ms = 300237 /
570525 / 791006 / 1949105`。

dream-engine 已经有了，而且 `300237` 正是它触发的证据：

```rust
// dream-engine crates/dream-engine-providers/src/http_client.rs
const READ_TIMEOUT: Duration = Duration::from_secs(300);   // 300_000 ms
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
```

刻意是 **read** timeout 而不是整请求上限（模型流式回答本来就可能跑很久，整请求封顶会
砍掉长回答，比它要治的毛病更糟）。更长的那几个值来自重试叠加。所以**没有加新的超时**。

**但 B6 的分类错误是真的，而且是这份报告里最值得修的一条**：

```rust
// 修复前：连不上和超时共用一个分类
ProviderError::Connection(_) | ProviderError::Http(_) => provider_send_error(
    "The model provider could not be reached",
    AgentErrorCode::UserLlmProviderNetworkError,
    detail, true,
    AgentErrorResolutionKind::CheckProviderBaseUrl,
    Some(AgentErrorResolutionTarget::ProviderSettings),   // ← 指用户去改 base_url
),
```

用户实测供应商域名 `/v1/models` 返 200、无 key 返 401、460ms 响应——配置是对的，报告
的质问完全合理。读超时和「主机不可达」是两种故障，需要相反的答复。已修：`is_timeout()`
走 `UserLlmProviderTimeout` + `Retry`，不再指向 provider 设置；可观测侧也从 `network`
分出 `timeout`。

> 测试用真实的 `reqwest::Error` 做：起一个 accept 后永不回话的 TcpListener，配 100ms
> read timeout 发请求。reqwest 没有公开构造器，而「读超时 vs 不可达」正是手搓替身会
> 假设、而不是证明的那件事。

---

## B2 + B3：同一条链路上的三个独立缺陷

报告把它们列成两条，但 2,553 条日志（占全部 WARN/ERROR 的 50%）都来自
`useDeliveryFolders` 这一个 hook：它从助手回复里认出「交付文件路径」，探测元信息，
再把父目录挂到项目上。

### B3 的 URL 是怎么变成 `s://` 的

报告注意到日志里是 `s://api.amemv.com/...` 而不是 `https://`，推断「上层做了协议截断」。
方向对，机制更朴素——裸路径正则的盘符分支：

```
((?:[A-Za-z]:[\\/]|\/(?:Users|home|tmp|...)\/)[^\s`<>"'，。；）)]+)
```

`[A-Za-z]:` 只要一个字母，于是它能从 `http**s:/**/` 的 `s` 开始匹配。回复里每个裸 URL
都被切成「路径」`s://host/...`，再过 `resolveLocalFileLinkPath`——那里只拒 `^https?://`，
`s://` 反而命中了 `/^[A-Za-z]:[\\/]/` 的盘符分支，被当成 `S:` 盘。

两处都修了：正则加盘符前的 lookbehind；`markdownUtils` 里拒掉带 authority 的单字母
scheme（本地路径的冒号后面从不跟 `//`，这就是唯一可靠的判据）。

### B2 的 409 不是「不判重」，是前后端判据差一个方向

报告说「前端维护已注册路径集合，409 后停止重试」。前端其实有集合，也确实分别处理了
`overlap` 和 `duplicate`（`ExplorerContainer.tsx` 两个分支文案不同）。问题在**判据本身**。

后端的重叠检查是**双向**的：

```rust
if new_path.starts_with(&existing_path) { return Ok(entry.clone()); }   // 在根之内 → 聚焦
if existing_path.starts_with(&new_path) { return Err(ProjectExplorerOverlap { .. }); }  // 包含根 → 409
```

前端只判了一个方向：

```ts
if (!roots.some((root) => folderContains(root, folder))) {
  /* 去 attach */
}
```

于是一个**祖先**目录永远显示为未关联：每轮重新 POST、每轮收 409，永不收敛。这解释了
报告里最刺眼的那个数——`project_01a22fd4` 单项目 895 次 = 99.6%，以及它为什么在用户
12-08 清理掉 6 个挂载之后才开始上升（清理把中间层的根删了，交付路径的父目录于是变成了
剩余根的祖先）。报告把这条标为「时间相关推断，未做定点复现」，推断是对的。

已修：两个方向都算「已覆盖」；并把 `overlap`/`duplicate` 当终态——被拒绝的 attach 是
项目对这个目录的定论，不是暂时没找到，重试只会拿回同一个 409。

### 还有一个倍增器：账本每次挂载清零

探测账本原来是 `useRef`：

```ts
const processed = useRef(new Set<string>());
const attempts = useRef<DeliveryAttempts>(new Map());
```

每次挂载——也就是**每次切会话**——都从空开始，把这个会话历史上失败过的路径按
`DELIVERY_MAX_ATTEMPTS = 3` 重探一遍。两个上限只约束了单次挂载的流量，真正的倍增器是
挂载频率。已移到模块级并加 20,000 条淘汰上限。

顺带：`AppData/Local/Temp` 这类纯 scratch 目录下的路径不再探测——agent 在一轮里写完就
删的临时文件（报告里 `wb-t4.json` 29 次、`wb-t5.json` 29 次……）只可能探测失败，其父
目录也不是谁会想挂到项目上的目录。**POSIX `/tmp` 刻意保留**：它同时也是真实输出目录，
而且现有测试明确断言 `/tmp/output/report.md` 是合法交付——那条断言是对的，不该顺手改掉。

---

## B1：可选技能缺失，每轮对话写一条 WARN

```rust
Err(error) if error.kind() == NotFound && matches!(item.source, Custom | Extension) => {
    tracing::warn!(skill = %item.name, source = ?item.source,
        "Skipping missing optional session skill; re-import or remove its catalog entry");
    continue;
}
```

报告的三条分析全部成立：文案写明了应对动作，实现只 `skip` 不清理，判定为 `optional`
却用 WARN。关键在于**会话技能解析每次对话都跑**，而「清单行指向的目录不在了」是个不会
自己消失的状态——一条陈旧清单行能在进程余生里每轮写一条。该用户 15 个空壳目录 ×
每轮一组 = 2,265 条，占他全部 WARN/ERROR 的 45%。

已修：每个技能只报一次（`reported_missing_skills`，写锁内二次检查，因为两个对话同时
解析会同时通过读锁），之后降 debug。

**刻意没做自动清理**：catalog 来自 `list_available_skills_with_repo_for_user`，在一条
读路径上删用户的技能行，意味着一次目录临时不可达（网盘没挂载、外置盘没插）就会把用户
导入的技能永久删掉。那是比日志刷屏更坏的结果。空壳目录需要用户自己或升级流程清理。

## B5：stderr 写了就记 WARN

Agent CLI 把阶段计时写在 stderr（stdout 要留给协议），所以「写了 stderr」本身不说明
严重性。81 条内容全是 `[session/create] phase=validate-cwd durationMs=1 totalMs=1` 这类
正常追踪，被用户读作报错。

已修：只有结构化的 `[scope/step]` 进度前缀降 debug，其余保持 WARN——真实故障长得不一样
（`2026-06-05 03:27:44 [ERROR] agent.conversation_loop: …`、裸堆栈、provider JSON），
**认不出的也保持 WARN**：一条多余的警告，代价远低于一条被吞掉的错误。

## B7：provider 空串

`model.provider_id` 为空串时直接去查库，查不到再把空 id 当成「缺失的 provider」报回来，
得到 `Provider '' not found`——既没说出问题（这个会话压根没绑模型）也没给下一步。

已修：空绑定在查库前就失败，公开文案改成「这个会话还没选模型，请在设置里选一个」。

> ⚠️ 这条差点踩到跨层字符串匹配：`employeeDisplay.ts` 有
> `/^Provider '.*' not found$/` 在匹配 `one_employee_runs.error` 里存的字符串。
> 那个字符串来自 `ConversationError::ProviderNotFound` 的 Display，**没有改动**，
> 匹配照旧。改的只是 `AgentError::public_message()` 和 HTTP 错误映射。

## B8：是症状，不是病

`error_cause="resolve a..."` 被日志截断，报告建议「补全 error_cause 以便定位」。截断的
原文是 `resolve agent binding: {e}`（`assistant/service.rs` 三处）：

```rust
.map_err(|e| AssistantError::Internal(format!("resolve agent binding: {e}")))?
```

**异常其实是被处理了的**——`map_err` 到 `Internal`，再映射成 500。一次数据库失败返 500
是正确行为。真正要查的是「这次查询为什么失败」，而报告自己的附录 A.7 给了答案：
`one-backend.db` 810 MB、`PRAGMA quick_check(1)` 耗时 **15.19 秒**（告警阈值 1 秒）、
`/api/conversations` 579~765 ms、约 24 万条消息。全库 1 次 500 属于这个背景下的偶发。

**未改动**，因为改 B8 本身（比如把 `error_cause` 打全）治不了它。库体积和 `messages`
表的索引是另一件事，需要单独立项。

---

## 改了什么

**dream-core** `febd934`

| 文件                                                               | 改动                                |
| ------------------------------------------------------------------ | ----------------------------------- |
| `manager/dream_engine/error.rs`                                    | B6：超时从「连不上」里分出来        |
| `manager/dream_engine/error_test.rs`                               | 两个用真实 `reqwest` 超时错误的测试 |
| `capability/skill_manager/{engine,mod}.rs`                         | B1：缺失技能每个只报一次            |
| `capability/cli_process/spawn_sdk.rs`                              | B5：stderr 进度前缀降 debug         |
| `error.rs` / `routes/error_mapping.rs` / `factory/dream_engine.rs` | B7：空 provider                     |
| `plugins/dingtalk/plugin.rs`                                       | B4：对端关闭就重新注册              |

**dream-ui** `bc8e31fa`

| 文件                             | 改动                                                |
| -------------------------------- | --------------------------------------------------- |
| `explorer/deliveryFolders.ts`    | B3：正则 lookbehind、scratch 目录过滤、账本移出组件 |
| `explorer/useDeliveryFolders.ts` | B2：双向覆盖判断、409 当终态                        |
| `Markdown/markdownUtils.ts`      | B3：拒单字母 scheme + authority                     |

**dream-ui** `9d1efb67` — 测试隔离修正，见下。

验证：dream-core `cargo nextest run -p dream-core-ai-agent` 1217/1217、
`-p dream-core-channel` 全绿、`cargo fmt --check` + 两个 crate 的 clippy 干净；
dream-ui `tsc --noEmit` 0 错、`tests/unit/{renderer,preview,previews,workspace}`
401 文件 / 3587 测试全过。

### 一个本该自己抓到的问题

第一次推送被 Main Guard 拦下：`tests/unit/renderer/useDeliveryFolders.dom.test.tsx`
的「重试几次后放弃」挂了。账本从 `useRef` 移到模块级之后，这个文件的四个用例开始
互相串——它们共用 `project-a` 和同一批 `C:/gone/...` 路径，后面的用例一开始就带着
前面留下的失败计数。断言本身是对的，缺的是隔离（`beforeEach(resetDeliveryLedger)`）。

**我本该按 hook 名搜测试文件，而不是按符号名**（`grep "markdownUtils\|
resolveLocalFileLink"` 搜不到一个叫 `useDeliveryFolders.dom.test.tsx` 的文件）。
改完一个模块，用**文件名和模块名**在 `tests/` 里搜一遍，再跑整个相邻目录。

同时补了一条用例覆盖这次真正的行为变化：unmount 后重新挂载不再重探。原来 `useRef`
的重置是被用例隔离顺带盖住的，不补等于少了覆盖。

## 本地测试二进制（12-13 重编）

另一个会话在我改到一半时跑过 `cargo build --release`，编出来的
`dream-core/target/release/dreamcore.exe`（10:17，早于我 10:40 的提交）**是个半成品**：
独有字符串法一验——`Skipping missing optional session skill (already reported)` 命中、
`DingTalk WS closed by peer immediately after connecting` 和
`This conversation has no model provider selected` 缺失。它带着我当时未提交的部分改动，
谁拿它当基准测都会得到错结论。它交接里说的「仓库里那 5 个不是我改的未提交文件」，就是
我的在途编辑。

**不能在共享工作树里重编**：dream-core 当时还有第三个会话的 3 个未提交文件
（`factory/{acp,dream_engine,session_mcp}.rs`），直接编就是重蹈覆辙。改为：

```powershell
git worktree add --detach D:\dream\dream-core-cleanbuild origin/main
cargo build -p dream-core-app --release   # 冷编 9m16s，自带独立 target
```

产物已覆盖 `dream-core/target/release/dreamcore.exe`（12-13 17:27），验收：

| 检查                                              | 结果                        |
| ------------------------------------------------- | --------------------------- |
| 我的 4 条独有字符串（B1 / B4 ×2 / B7）            | 全部命中                    |
| `9cec8af` 的 2 条（另一个会话的会话模型恢复修复） | 全部命中                    |
| `dreamcore --version`                             | `dreamcore 0.1.113`，exit 0 |
| `/api/one/billing/checkout`                       | MISS = **个人版**           |

> ⚠️ 验版本边界别用 `/api/one/devops/**`：devops 和 employee 是刻意**不**门控的两个
> crate，个人版也有——我第一次就是这么探错的，12-08 下载的那个已知是个人版的 bundled
> 二进制在同一个探针上同样命中。要用 `billing`/`sso`/`org`/`platform` 这几个真正被
> `enterprise` feature 门控的。

`resources/bundled-dreamcore/` 里 12-08 下载的 v0.1.113 **没有动**——换它等于改掉客户端
实际跑的后端，而且同期有别的会话在改 dream-ui，那是单独的决定。临时 worktree 已
`git worktree remove --force` 删除，主工作树里别人的在途改动原样未动。

## 真机验证（12-13，bundled 二进制）

起了一个**可达但永不回应**的本地服务当供应商（`/v1/models` 返 200 的模型列表、
`/v1/chat/completions` 接下连接后永不写回），用 bundled 的新二进制跑独立实例
（独立端口 + 全新 data-dir，不碰用户数据），建 provider → 建会话 → 发消息。

**B6（超时归因）**——会话里实际收到的载荷：

```json
{
  "message": "The model provider did not respond in time",
  "code": "USER_LLM_PROVIDER_TIMEOUT",
  "ownership": "user_llm_provider",
  "retryable": true,
  "resolution": { "kind": "retry" }
}
```

`code` 从 `USER_LLM_PROVIDER_NETWORK_ERROR` 变成了 `USER_LLM_PROVIDER_TIMEOUT`，
`resolution.kind` 从 `check_provider_base_url` 变成 `retry`，**且不再带 `target`**，
所以卡片不会再把用户指向 provider 设置。用户消息到错误之间 **300,211 ms**——和缺陷
报告里那条 `elapsed_ms=300237` 几乎一致，证明是同一个 300s read timeout。

前端文案另行核过：`USER_LLM_PROVIDER_TIMEOUT` 在**全部 13 种语言**里都有 title/body，
不存在改了错误码反而掉文案的回归。中文从
「无法连接模型服务商 / 请检查网络、代理和 Base URL」变成
「模型服务商响应超时 / 请稍后重试，或切换到更稳定的服务商」。

> `ownership` 仍是 `user_llm_provider`，**这是故意没改的**：它是归属分类（用户配的模型
> 服务商 vs Agent vs 未知上游），不是在说"怪用户"。会误导人的是 `resolution.target`，
> 那个已经去掉了。

**`9cec8af`（模型恢复后同一会话能继续）**——把同一个 provider 的 base_url 指向一个能
正常流式回答的 mock（**模型 id 不变**，正是旧代码复用陈旧任务的条件），在**同一个会话**
里再发一条：

```
[right] text  status=finish  hi
[ left] tips  status=error   code=USER_LLM_PROVIDER_TIMEOUT
[right] text  status=finish  say pong
[ left] text  status=finish  PONG-FROM-RECOVERED-PROVIDER
```

5 秒内返回，mock 的访问日志确认请求打到了**新的** base_url。

**没有验的**：没有驱动 Electron 界面点一遍。改动落在后端载荷，前端按 `code` 取本地化
文案这一层是单独核的（13 种语言都有），渲染链路本身这次没碰。

## 收尾：把两条遗留也做了

### 一、插件放弃重连后，状态第一次说真话

原来的链路只有去路没有回路。插件把平台连接跑在一个 detached task 里，循环
连不上就退避重连、连续失败到上限就 `break`。`break` 之后：task 没了，**别的什么
都没变**——实例还在 manager 的 map 里，`ChannelPlugin::status()` 还答 `Running`，
`channel_plugins.status` 列还写着 `running`，设置页还是一个已连接的绿点。
`PluginCallbacks` 里只有 `message_tx` / `confirm_tx`，没有任何一条路让后台任务
告诉 manager「我不干了」。

新增 `plugin_fault.rs` 的 `PluginFaultReporter`：

```rust
// 放弃重连的那一支
if consecutive_errors >= MAX_RECONNECT_ATTEMPTS {
    error!("Telegram max reconnect attempts reached, stopping poll loop");
    fault.report(format!("Telegram getUpdates failed {consecutive_errors} times in a row"));
    break;
}
```

一次 report 同时做两件事：

- 插件自己的 `status()` 改成 `self.fault.apply(self.status)`，把 `Running` 重写为
  `Error`。**只重写 `Running`**——用户事后停掉的插件该读 `Stopped`，初始化就失败的
  本来就是 `Error`。
- manager 在 `callbacks_for_plugin()`（原 `callbacks_for_owner`，现在按插件而不是
  按用户建）里挂了一个 watcher task，收到 report 就写库 `error` + 广播
  `channel.plugin-status-changed`。

顺带把 `connected` 的口径改对：原来等于「实例在 map 里」，现在等于「实时状态是
`Running`」。前面那个口径对一个任务已死的插件永远是 `true`。

### 二、三个插件里同一族的重连缺陷

查上报通路时发现 B4 那个「服务端正常关闭被当成终止」不止钉钉一处，而且还有
一个方向相反的孪生缺陷。抽成了共享的 `reconnect.rs`：

| 插件    | 原行为                                                  | 后果                                                    |
| ------- | ------------------------------------------------------- | ------------------------------------------------------- |
| 钉钉    | `Close` → `Ok(())`，调用方 `break`                      | ticket 到期（正常事件）**永久停掉插件**（已于前一轮修） |
| Lark    | 同上，一字不差                                          | 同上                                                    |
| Slack   | `Close`/`disconnect` → `Ok(())`，调用方**清零错误计数** | 服务端秒断时**既不退避也够不到上限**，死循环敲连接端点  |
| Discord | `ConnResult::Reconnect` 同样清零                        | 同上                                                    |

两类症状是同一个 `Close` 帧，区分它们缺的是**这条连接活了多久**。
`connection_was_productive(lived)`（阈值 30 秒）现在是四个插件共用的那一次判断：
活够了就清零重连，秒断就计入失败，让上限和退避照常生效。

### 三、B8 下游：`quick_check` 15 秒

报告附录 A.7 的 `PRAGMA quick_check(1)` 耗时 15.19 秒、告警阈值 1 秒。查下来
「阈值 1 秒」不是我们设的，是 **sqlx 的默认值**：

```rust
// sqlx-core-0.9.1/src/connection.rs:201
slow_statements_level: LevelFilter::Warn,
slow_statements_duration: Duration::from_secs(1),
```

本仓库从没覆盖过它。而 `quick_check` **按设计就要读完每一页**，耗时随库体积线性
增长——本机 68 MB 的真实库实测 0.82 秒（热缓存），照这个斜率约 85 MB 以上就必然
越过 1 秒。也就是说**任何一个库长大了的用户，每次启动都会收到一条读起来像故障的
WARN**，而它什么事也没有。报告里那 5,032 条告警就包含它，还得先排查一遍才能排除。

改动：

- 检查改在 `Database` 自己持有的单连接池上跑，`disable_statement_logging()`，
  sqlx 不再为它报警；耗时改由我们自己用 `info!(elapsed_ms = …)` 如实记一条。
- 检查跑完立刻 `pool.close()`，不长期占着句柄。

> ⚠️ **这里我自己引入过一个真回归，被既有测试当场抓住。** 第一版用的是一条裸
> `SqliteConnection`，`Database::close()` 管不到它。于是
> `recovery_rebuilds_after_corruption_surfaces_on_an_open_pool` 红了：恢复流程要把
> 损坏的库改名做备份，而那条连接还开着，Windows 上 `ERROR_SHARING_VIOLATION`
> ——报错里不会提到任何别的程序，因为占着文件的就是本进程。这正是
> `database.rs` 里早就写着的那段注释警告过的事。
> 改成池之后 `close()` 重新成为「此文件上再无 SQLite 句柄」的唯一闸门，
> 语义和改之前完全一致。
>
> 判据：**在 Windows 上给一个会被改名的文件新开句柄，必须先回答谁来关它。**

顺带补上了这条路径此前一个测试都没有的三个用例：健康库通过、**中间页被写坏
仍能检出**（页 1 头部完好，正是那种能打开、只在某次列表查询上报 500 的形状）、
文件不存在时如实报告而不是凭空造一个空库出来。

`/api/conversations` 的 579~765 ms **没有动**：`conversations` 表的
`(user_id, updated_at DESC)` 复合索引本来就在，页查询走的就是它；在没有拿到那台
810 MB 机器上的 `EXPLAIN QUERY PLAN` 之前，我不打算宣称知道那 600 毫秒花在哪。

## 遗留

1. ~~插件放弃重连后数据库状态仍是 `Running`~~ — 已做，见上面「收尾」。
2. ~~`quick_check` 15 秒~~ — 已做。但 **`/api/conversations` 579~765 ms 仍未定位**，
   需要那台机器上的 `EXPLAIN QUERY PLAN`；810 MB 的库本身也还没有任何清理或归档机制。
3. **用户机器上那 15 个空壳 skill 目录**仍在，只是不再刷屏。见 B1 里为什么刻意不自动删。
4. **这两个提交都还没发版**：dream-core 的改动要先发 dreamcore、再 bump dream-ui 的
   `dreamcoreVersion` 才进安装包；dream-ui 的改动等下次打包。
5. 同一位用户 12-13 / 12-14 又交了两篇补充（C1–C7 上下文压缩漂移、D1–D5 外部浏览器桥），
   核实与处置见
   [session-2026-12-14-compaction-drift-and-webbridge-triage.zh-CN.md](./session-2026-12-14-compaction-drift-and-webbridge-triage.zh-CN.md)。
6. `tests/unit/renderer/mermaidBlockPanZoom.dom.test.tsx` 是**偶发**的：它让 12-12 的
   Main Guard（run 48985046163）红过一次，但本地 7/7 过、本次两轮 CI 都没再复现。
   按 AGENTS.md 的说法，这类是 CI 上的 CPU 争用导致的，不是真实回归。
