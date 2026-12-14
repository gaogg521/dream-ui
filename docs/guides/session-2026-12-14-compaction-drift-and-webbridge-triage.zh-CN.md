# 缺陷报告补充篇 C/D 核实与处置（2026-12-14）

同一位用户在 12-12 主报告（B1–B9，见
[session-2026-12-13-user-defect-report-triage.zh-CN.md](./session-2026-12-13-user-defect-report-triage.zh-CN.md)）
之后又交了两篇：

- 12-13《补充篇・上下文压缩导致会话目标漂移》—— C1–C7
- 12-14《补充篇二・Kimi WebBridge 异常批量开窗》—— D1–D5

现象描述全部属实，**根因归属有一半不对**，和主报告是同一个模式：统计可信，推断不可信。

---

## 最关键的一条：那条会话的压缩根本不是我们做的

报告把 C1/C2 归到 `dream-engine-agent/src/compact/prompt.rs`，**引文逐字准确**——那个
文件确实有 9 节摘要模板、第 9 节确实只要求引用「最近一条」用户请求、注入语确实是
`Pick up the last task as if the break never happened`。

但那条会话的后端是 **Claude Code（ACP）**，这条路上的压缩由 Claude Code 自己完成：

| 组件                                       | 职责                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `claude.exe`（Claude Agent SDK）           | 产生摘要，模板是它自己的                                                    |
| `claude-agent-acp/dist/idle-compaction.js` | 只负责**触发** `/compact`（`this.host.compact()`），自己不写任何摘要 prompt |
| `dream-engine-agent/src/compact/prompt.rs` | 只管 `dream`（1ONE CLI）类型会话                                            |

**证据为什么会骗人**：dream-engine 那段注入语是照抄 Claude Code 的，两边措辞几乎一样，
所以在 `dreamcore.exe` 里 grep 到字符串**无法区分是谁**。报告自己也声明「源码位置由
二进制调试路径字符串推得，未经阅读源码验证」。

⇒ **按报告建议去改 `prompt.rs`，对这个会话零效果。**

---

## 逐条判定

| 编号 | 报告结论                   | 核实                         | 属性     |
| ---- | -------------------------- | ---------------------------- | -------- |
| C1   | 摘要不抽约束，改 prompt.rs | 归因错，核心结论由 C2 承接   | 误判     |
| C2   | 无会话级目标槽             | **成立，且比报告说的更糟**   | ✅ 已修  |
| C3   | 摘要不落库、UI 不可见      | 取证无效，结论**部分不成立** | 见下     |
| C4   | 压缩按钮依赖 slash 列表    | **属实，真因更钝**           | ✅ 已修  |
| C5   | 19 会话共用工作区          | 事实属实，设计如此           | 特性缺口 |
| C6   | 同名会话无法区分           | 属实                         | 特性缺口 |
| C7   | 压缩后无自检回执           | 我们这层改不了               | 不可行   |
| D1   | 没有外部工具能力边界       | **部分不成立**，拦截点早就有 | 半对     |
| D2   | 无 `allowed_hosts`         | 同 D1                        | 半对     |
| D3   | 超时与外部状态不联动       | 不是我们的                   | ❌       |
| D4   | 工作区级记忆传染           | 不是我们的                   | ❌       |
| D5   | 外部操作无回放告警         | 特性建议                     | 特性缺口 |

---

## C2：助手规则此前只注入一次（已修）

### 真相比报告说的更糟

ACP 会话的助手规则走 `conversation.extra.preset_context`，被
`capability/first_message_injector.rs` 拼成 `[Assistant Rules]` 块，**只加在
`session/new` 之后那一条 prompt 前面**——由 `AcpSession::pending_session_new_prelude`
这个一次性标志触发，`manager/acp/session.rs` 的注释写得很明白：

```rust
/// Starts `false` so resume paths, warmup-only flows, and aborted
/// session/new attempts all correctly observe "no prelude pending".
pending_session_new_prelude: bool,
```

于是规则成了**会话正文里的一行普通文本**，有两个后果：

1. **压缩会吃掉它。** 桥接 CLI 自己总结历史，摘要留什么由总结器判断，几百条消息之前
   声明过一次的范围约束通常不在其中。用户那三天「只做 B 站」的会话跑去发抖音/小红书/
   小黑盒，每次压缩一次。
2. **resume 之后干脆没有。** 标志起始为 `false`，重启后重建的会话**余生都不带规则**。

> ⚠️ 报告给用户的「临时办法」是**错的**：它说「把约束写进助手规则 `rules_content`，
> 那是唯一会被压缩保留并每次注入的层」。它不是每次注入，是**一次**。照做也救不了。

### 改法（用户拍板：每轮注入）

新增 `manager/acp/hooks.rs::AssistantRulesHook`，注册在 `SessionNewPreludeHook`
**之前**：

```rust
// Peek, never take: SessionNewPreludeHook owns that flag and runs next.
if ctx.session.has_pending_session_new_prelude() {
    return prompt;
}
```

- 首轮：规则块仍由 `SessionNewPreludeHook` 连同一次性的技能索引一起加，这个 hook 让路，
  所以**不会出现两个 `[Assistant Rules]`**。
- 之后每一轮（含 resume）：本 hook 重新加一次。
- 技能索引**刻意不跟着每轮重发**——那是一次性目录，不是常驻指令。

**成本与缓存**：规则块加在**最新那条用户消息**的开头，更早的消息逐字不变，所以服务商
的 prompt 缓存前缀不受影响；代价是这个块的 token 每轮各付一次。这是用户明确选的那一边
（另一个候选是「只在检测到压缩之后补注入一次」，近乎零成本但 resume 仍漏）。

`format_assistant_rules` 现在是规则块形状的唯一来源，两个 hook 共用，免得同一段格式
写两处。

### 两个既有测试断言的正是这个缺陷

`tests/prompt_pipeline_integration.rs` 里 `second_prompt_is_passthrough` 断言第二轮
`out == "second"`、`resume_path_does_not_inject` 断言 resume 原样放行——它们把 bug 当成
契约钉住了。而且那个文件的 `make_pipeline()` 当时**没有**和 `agent.rs` 的注册保持一致。
两件一起改：管线对齐生产（顺序也一样），断言改写为新契约，并加了「没配规则就别凭空长
出一个空块」的用例。1219/1219 通过。

---

## C3：取证方法无效，结论部分不成立（本轮未改）

报告的 SQL 是

```sql
SELECT count(*) FROM messages WHERE content LIKE '%<analysis>%';   -- 0
```

`<analysis>` 是 **dream-engine 的**标签格式，ACP 会话的摘要压根不以消息形式经过
dream-core，查到 0 是必然，证明不了任何事。

实际情况：

- **压缩事件本来就在他的会话里**。适配器 `context-compaction.js` 的默认呈现是
  `presentation: options.presentation ?? "tool_call"`，压缩以一次工具调用的形式上报。
  他数到的 3 次 `Compacting completed` 就是它。所以「UI 不可见」不成立。
- **摘要正文确实拿不到**，但原因很具体：另一种呈现 `compaction_update` 会把
  `summary: [{type:"text", text}]` 一起发过来，它由客户端能力
  `capabilities.session.compaction` 开关——而我们 pin 的
  `agent-client-protocol-schema 1.5.0` 的 `ClientSessionCapabilityes` 里**只有
  `config_options` 和 `_meta`，没有 `compaction` 字段**，用类型化 API 声明不了。

⇒ 「让用户看到摘要」是**可达的**，代价是升 `agent-client-protocol` 依赖 + 加一个 UI
面。那是功能不是修 bug，本轮没做。

`compact_boundary` 本身我们也收得到（`dream-core-session/src/adapter/claude.rs:340`，
带 `trigger`/`pre_tokens`/`post_tokens`），目前只拿来重置 token 水位、发一个空
`Heartbeat`。注意那条路是 stream-json 适配器，和本例的 ACP 路不是同一条。

---

## C4：我们在问之前就显示了「不支持」（已修）

报告定位到 `onCompact` 的门：

```tsx
onCompact={
  !teamSendMessage && slashCommands.some((c) => c.source === 'acp' && c.name === 'compact')
    ? () => executeCommand({ input: '/compact', files: [] })
    : undefined
}
```

属实。但它把原因归给「CLI 没把 `compact` 报进列表」，**真因更钝**：

- `useAcpMessage.ts` 里 `slashCommands` 初值 `[]`，并且**每次切会话都重置为 `[]`**；
- 填充是异步的（`ensureConversationRuntime` → `fetchAcpSlashCommands`）；
- 失败被 `.catch(() => {})` 吞掉，空结果也 `if (!commands?.length) return;` 原地不动。

也就是说：**每次打开一个 ACP 会话，从切过去到拉取返回的那整段时间，UI 显示的都是**

> 当前会话尚未提供直接压缩能力，可新建会话继续。

大会话冷启动时这个窗口是几秒到几十秒；拉取失败则一直停在那，直到用户切走再切回。
而「新建会话」恰恰会丢掉用户想压缩保留的上下文——**错的判断比没有判断更坏**。

改法：`useAcpMessage` 新增 `slashCommandsStatus: 'pending' | 'ready' | 'failed'`
（空结果也算 `ready`：问过了，答案就是空），`ContextUsageIndicator` 新增可选
`compactSupportStatus`，三态分开：

| 状态                 | 文案                                                            |
| -------------------- | --------------------------------------------------------------- |
| `pending`            | 正在确认该会话是否支持压缩。                                    |
| `failed`             | 无法读取该会话的可用命令，发一条消息可重试。                    |
| `ready` + 无 compact | 保持原文案（真的不支持）                                        |
| `undefined`          | 保持原行为——dream-engine 会话不做探测，`onCompact` 就是全部答案 |

两个新 key 已按 i18n 技能加进全部 13 种语言，`i18n:types` + `check-i18n.js` 通过。
`ContextUsageIndicator.dom.test.tsx` 加了 4 个用例，含「不报状态的宿主不许开始显示
正在确认」这条回归护栏。

---

## D1/D2：「One Work 没有外部工具体系」不成立

拦截点早就有，**而且个人版也编进去了**：

- `manager/acp/permission_router.rs` 的 `tool_call_security_gate` 在**每一次** ACP 权限
  请求上先跑，拿得到命令原文、`is_network_fetch`、`is_terminal_tool`，以及带
  `conversation_id` 的 `ToolCallContext`；
- `dream-core-app/src/services.rs` 里个人版装的是 `LocalToolSecurityGate`，那段注释
  本身就是一次同类修复的记录：

  > The personal build used to pass `None` here, which was correct for a standalone
  > user and wrong for the population that actually runs it: an enterprise member's
  > desktop client.

真正的缺口是**没有「人在哪里配」**：`ToolSecurityPolicy` 只能由企业服务器同步下来，
单机用户没有任何入口，于是策略为空、`is_permissive()` 短路、全部放行。

而 `blocked_command_patterns` 是**大小写无关的子串黑名单**，`xiaoheihe.cn` 这种其实
已经能表达。所以 D2 不是「要新架构」，是三件小事：①单机入口 ②白名单语义
③作用域按会话而不是按机器。

---

## 不是我们的

- **D3（超时不联动）**：`timeout 90 curl -m 80` 是模型自己在 Claude Code 的 Bash 工具里
  跑的，我们既不产生也拦不到；「客户端超时后插件继续导航」是 HTTP 客户端断开不等于
  服务端中止，第三方桥没有 abort 接口我们也无从调用。
- **D4（工作区记忆传染）**：`claude-bridge-isolated-home` 是我们建的
  （`dream-core-common/src/agent_bridge.rs`，为了不污染用户真实 `~/.claude`），但
  `projects/<工作区>/memory/` 的作用域规则是 **Claude Code 自己的记忆特性**，按工作区
  目录键。19 个会话共用一个工作区（C5）⇒ 共用一份记忆，是 C5 的下游。
- **C7（压缩后自检回执）**：注入语里那句 `do not acknowledge the summary` 是
  **Claude Code 自己写的**，要求它开口自报会和 CLI 的指令直接冲突。

---

## 判据

1. **一条字符串同时存在于我们和上游，它就不能用来定位是谁跑的。** dream-engine 的压缩
   注入语照抄了 Claude Code，于是二进制 grep 在 ACP 会话上给出了错误答案。确认「哪条
   代码路径跑了」要从会话的 `agent_type` 往下走，不能从字符串往上猜。
2. **「某某层会保留」这种说法必须找到那个 take/mark 看一眼。** 助手规则看起来是常驻
   配置，实现是首条消息前缀——差别只有在读 `pending_session_new_prelude` 的生命周期
   注释时才看得见。
3. **空列表不是答案，是还没问。** 任何从「异步拉来的列表」里读出来的否定判断，都要先
   回答「问过了吗」；尤其当那个判断会把用户引向破坏性操作时。

---

## 兼容性：独立用 Claude Code 没事，走我们的 ACP 才出事

用户提的那个判断是对的，而且查下来**两处差异都是我们造成的**。

### 一、我们把用户自己的 `~/.claude` 整个藏掉了

provider 桥接生效时我们给桥接的 CLI 设 `CLAUDE_CONFIG_DIR` 指向隔离目录
（`dream-core-common/src/agent_bridge.rs`），理由成立——用户真实的
`~/.claude/settings.json` 的 `env` 块会覆盖桥接注入的 `ANTHROPIC_BASE_URL`。

但 claude 二进制自己的措辞是：

> the folder named local in **`.claude` in your home folder, or in the folder that
> the `CLAUDE_CONFIG_DIR` environment variable names if it is set**

它**整体替换**配置目录。这台机器上的实测对比：

|                                            | 用户真实 `~/.claude/` | 我们的隔离 HOME    |
| ------------------------------------------ | --------------------- | ------------------ |
| `CLAUDE.md`（用户级常驻指令）              | ✅                    | ❌                 |
| `agents/`（自定义子代理）                  | ✅                    | ❌                 |
| `.claude.json` / `projects/` / `sessions/` | ✅                    | ✅（CLI 自己写的） |

独立用 Claude Code：`~/.claude/CLAUDE.md` 每轮进系统提示，压缩吃不掉。
走我们的 ACP：那个文件根本没被读到。这正好解释了报告里那句「这条规则用户本来
已经写在项目里的 AGENTS.md，只是没进会话层」。

**已修**（`5446b27`）：新增 `factory/claude_user_assets.rs`，每次拼桥接 env 前把
`CLAUDE.md` 和 `agents/` 镜像进隔离目录。单向、每次刷新（改了下次生效，删了镜像也删）。
`settings.json` 和 `.claude.json` **刻意不复制**，各有一个护栏测试钉住。
`user_claude_home()` 认用户自己设的 `CLAUDE_CONFIG_DIR`——他要是搬过家，拿
`~/.claude` 去镜像等于用空目录盖掉他的真东西。

> 镜像是单向的：应用内 `/memory` 的改动落在副本上，不会写回用户自己的文件。保守方向，
> 但两边会漂移，所以用刷新而不是合并。

### 二、助手规则该走适配器自带的系统提示扩展点

12-13 那版让规则每轮跟 prompt 正文走，行为正确但不是正路。适配器
`client-system-prompt.js` 的 `sessionSystemPrompt` 会读 `session/new` 的
`_meta.systemPrompt`，对象形式原样转给 SDK：

```js
return { ...metaPrompt, type: 'preset', preset: 'claude_code' };
```

所以 `_meta: { systemPrompt: { append: "<规则>" } }` 就能把规则放进真正的系统提示——
Claude Code 放 `CLAUDE.md` 的同一层。三点都更好：**不用升依赖**（`_meta` 是协议扩展字段，
1.5.0 就有）、**每轮零额外 token**（系统提示是缓存前缀）、**天然扛压缩**（每轮重建，
不在被总结的历史里）。

**已修**（`a5efe02`）：路由由 catalog 行决定，不嗅探后端名（`mode_normalize` 的既定做法）——
`BehaviorPolicy` 新增 `system_prompt_via_meta_field`，迁移 066 只给没有这个键的 Claude Code
行写上。不声明的后端（Codex、Antigravity）继续走每轮正文前缀，两条路都有用例钉住。

⚠️ `open_session_resume` 自己拼 `_meta`，而 `NewSessionRequest::meta` 是**覆盖不是合并**——
它现在从 `params.base_meta()` 起手，否则一次 resume 会把系统提示悄悄丢掉、那条会话余生
都没有助手规则。

---

## D1/D2：单机也能设工具调用边界

拦截点一直都在，而且个人版也编进去了（`permission_router.rs` 的
`tool_call_security_gate`，拿得到命令原文、`is_network_fetch`、`is_terminal_tool`）。
缺的只是**没有人能把规则放进去**：`ToolSecurityPolicy` 只能由企业服务器同步下来，
单机用户没有任何入口，于是策略为空、`is_permissive()` 短路、全部放行。

改动：

| 层         | 做法                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 策略       | `ToolSecurityPolicy` 加 `allowed_hosts`（公司侧也能下发）；新增独立的 `LocalToolPolicy`（`allowed_hosts` + `blocked_command_patterns`） |
| 存储       | 客户端偏好键 `toolSecurityLocalPolicy`；`GET/POST /api/tool-security/local-policy` 同时写内存和存储                                     |
| 加载       | 策略服务没有数据库，由网关在**进程首次调用**时读一次（`ensure_local_policy_loaded`）——只在别处推过之后才生效的护栏等于没有              |
| 会话作用域 | `conversation.extra.allowedHosts`，网关按 `context.conversation_id` 读                                                                  |
| 界面       | 设置 → 工具里的「工具调用边界」面板，13 语言                                                                                            |

**两个槽位不能合并。** 公司策略每次同步整体替换，而且全默认的 body 在那边是合法的
「不执行」指令——任何并进去的东西下次同步就没了。两层顺序评估，谁也不能放宽谁。

**白名单是这里唯一说「允许什么」的字段。** 黑名单表达不了「这台机器只跟 bilibili.com
说话」，你得把整个互联网枚举一遍。空列表 = 不限制主机，必须是 opt-in，否则所有存量
安装一升级就断网。

**只检查带协议头的网址**，这是写在拒绝文案里的明说限制，不是疏漏：命令行里单写的
`member.bilibili.com` 和 `config.release.json` 没法在不猜 TLD 的情况下区分，而因为
命令里提到一个文件名就拒绝执行，比有个写明的盲区更糟。

**会话的列表只能收紧、不能放宽**：会话是智能体能被说服去创建的东西，让它加一个主机
会让机器的边界变成摆设。

顺带修的性能问题（复查自己代码时发现）：`conversation_allowed_hosts` 原本对**每一次**
工具调用都读一次库，哪怕命令里压根没有网址。现在先 `hosts_in_text` 判一次，空就跳过——
一个会话几百条 `ls`/`cargo build`，每条都查一次库不值当，何况这个闸门服务的正是那位
库已经 810 MB 的用户。

### D3：只有一片是我们的

报告那个现象不是我们的：那条 `curl` 跑在 Claude Code 自己的 Bash 工具里，我们看不见也
拦不到；第三方桥没有 abort 接口，我们也无从调用。

但回查发现同一个误读在**我们自己的 `ExecCommand`** 里也存在：超时后我们杀进程树、回执
写了「Command timed out after Nms」+ 部分输出（所以「空结果」这条不成立），**但没说
副作用可能已经发生**，而且 `is_error: true`。模型读到「超时 + 错误」会判成「失败了，重试」——
对一条有副作用的命令那就是错的。已修（dream-engine `d22eaa5`）：回执明说结果未知、
不是失败，并让它重跑前先确认是否已生效、不可重复的别重试。

## 遗留

1. **C3 的摘要正文**：要把 `agent-client-protocol` 从 **2.0.0**（schema 1.5.0）升到
   **5.x**（schema 1.25.0，`ClientSessionCapabilities` 才有 `compaction` 字段），再声明
   能力、消费 `compaction_update`、做 UI。跨三个大版本、26 个文件 58 处引用横跨三个
   crate，是一次协议层迁移，不是一次 bump。未做。
2. **C5/C6/D5**：会话专属子目录、会话 tag、同名提示、外部操作回放——都是特性，未做。
3. **会话级 `allowedHosts` 没有界面**：后端已接（`conversation.extra.allowedHosts`，
   写入复用既有的会话更新接口），但设置里只做了机器级那一层的面板。
4. **D3 剩下的两条做不了**：代第三方桥调 `/abort`、给 Claude Code 自己的重试设上限——
   都不在我们这一侧。
5. **这些改动都还没发版**：dream-core 的要先发 dreamcore、再 bump
   `dreamcoreVersion`；dream-ui 的等下次打包。
