# 2026-11-30：历史只剩 3 条 · 缓存写入恒 0 · 排行加部门 · 企业自动重连

涉及 dream-engine、dream-core、dream-ui、dream-en 四仓。

## 1. 重启后侧边栏历史会话只显示最近 3 条

- 根因：`useSidebarHistoryPreviewLimit` 用「滚动区高度 − 置顶块 − 项目块」估算能放几行，项目文件夹一展开
  就算出 0 行，落到下限 3（`SIDEBAR_HISTORY_PREVIEW_MIN`）。滚动区本来就能滚，不该扣别的块。
- 为什么多发生在重启后：`useConversations` 把「保存过的空展开列表」当成首次运行，**每次启动把所有项目
  文件夹重新展开**；打开过项目里的会话又会把「项目」分组展开并持久化。
- 改法：条数只看滚动区高度，下限 20；展开偏好只要保存过（含空列表）就尊重。

## 2. 缓存写入一直是 0

链路：引擎解析 → 桌面端按轮上报 `client-usage`（个人渠道）/ 企业代理解析（公司渠道）→ `one_llm_calls`。

实测（公司 LiteLLM 网关 + OpenRouter，两次同前缀请求）：

| 上游形态                                | 缓存写入在哪                                                                               | 修复前               |
| --------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------- |
| GPT-5.6 `/v1/responses`                 | `input_tokens_details.cache_write_tokens`                                                  | 引擎写死 0           |
| Kimi `/v1/chat/completions`、OpenRouter | `prompt_tokens_details.cache_write_tokens`                                                 | 引擎、代理都没读     |
| Claude 经网关 chat completions          | **混进 `completion_tokens`**（`completion > total − prompt`，超出量 = 下一次的缓存读取量） | 写入 0，输出虚高     |
| 网关 `/v1/messages`（MiniMax 等）       | 只在 `message_delta` 给输入与缓存                                                          | 引擎丢输入与缓存命中 |
| DeepSeek / Qwen / GLM / MiniMax chat    | **上游不返回写入字段**（自动前缀缓存）                                                     | 0 是真实值           |

- Claude 那种是网关的缺陷，按「`total = prompt + completion` 不成立」拆回；超出量等于缓存读取量时不动
  （那是「总数不含缓存」的写法）。建议同时反馈给网关维护方。
- 口径：「总 Token」= 新输入 + 输出，缓存读写单列（有意如此，各报表一致）。
- **成本口径原来是错的**：`client-usage` 调 `record_turn`，缓存读写传 0，个人渠道的估算成本完全不含缓存。
  已改走 `record_metered_turn`。历史行不回算。
- **个人渠道按轮上报原来是累计值**：引擎 `AgentResult.usage` 是会话累计（`engine.rs` 的 `total_usage`），
  dream-core 原样放进用量帧的 `_meta`，桌面端每轮把它整份上报一次，后台的缓存读写与成本随轮次平方式虚高
  （图 1 里 13 次调用、5.7 亿缓存读取就是这么来的）。现在 dream-core 在 `_meta.turn` 里给当轮差值
  （`_meta` 保持累计给界面用），桌面端只认 `_meta.turn`。
  ⚠️ 桌面端这处改动依赖带 `_meta.turn` 的 dreamcore：只更新前端、pin 没改时，dream 会话不会上报用量。
  历史行不回算。
- 真机：隔离桌面端连隔离企业服务器，同一会话发三轮，服务器入库依次为写入 7293 / 9176 / 31、读取 0 / 0 / 7293
  （第三轮累计值是读 7293、写 16500）。

## 3. 用户 Token 排行加「部门」

`usage` 的 `byUser` 与企业报表 `topUsers` 返回 `department`：优先组织树部门（完整路径），否则 SSO 通讯录
部门路径（`one_user_org.org_unit_path`，再退 `one_sso_identities`）；多项目组取当前激活的那个。后台三处
表格展示，「用户分析」CSV 带部门，CSV 加了 UTF-8 BOM。

## 4. 企业服务器恢复后不自动重连

- 根因：连续 15 分钟不可达后 `recordEnterpriseReachability` 只把开关关掉；之后没有任何代码再访问服务器。
  离线起点还跨重启保留，所以开机时服务器稍有不通就立刻回退，并且再也回不来。
- 改法：自动回退时记 `one-enterprise:reconnect-to`；`useEnterpriseAutoReconnect` 每 30 秒（及联网/聚焦时）
  探测 `/api/one/org/context`，企业接口有应答（含 401）就恢复连接，不刷新页面。主动断开、退出登录、换服务器
  都会清掉这个标记。
- **限制**：升级前就已经回退到单机版的用户，本地没有可区分「自动回退 / 主动断开」的痕迹，需要手动连一次。

## 生效条件

- 缓存写入与按轮上报（个人渠道）、历史条数、自动重连：桌面端发版（含新 dreamcore + bump pin）。
- 成本口径、代理缓存写入、部门列：企业版服务端发版。
