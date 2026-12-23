---
name: config-guide
description: "查看和修改运行中的 sbot 配置。用于修改会话或智能体设置、启用工具或技能、添加或接入 MCP 服务器（包括用户说「添加 MCP 工具」）、管理频道、模型、存储、记忆和事项模板。"
---

# sbot 配置指南

用户提出明确的配置修改时，定位目标后执行修改并回读验证。仅在用户询问怎么操作时给出说明。

## 修改当前会话

1. 从系统提供的 `<sbot-session>` 读取 `apiOrigin`、`dbSessionId` 和 `agentId`。用该地址调用本机 sbot API，例如通过 `exec_command` 使用 `curl` 或 PowerShell 的 `Invoke-RestMethod`。响应体的 `success` 为 `true` 时读取 `data`。如果运行时信息缺失，使用已确认的本机实例和用户明确指定的会话；仍无法唯一定位时询问用户。会话数据库 ID、频道原始会话 ID 和 profile ID 各有用途。
2. 调用 `GET /api/channel-sessions/:dbSessionId/effective-config`，读取 `session.channelId`、`profile.id` 和 `resolved`。用户说「我的工作目录」或「切换我的智能体」时，以当前会话为范围。用户明确要改频道默认值时，操作该频道的 `workPath` 或 `agent` 字段。
3. 改当前会话时，先用 `GET /api/session-profiles/:profileId` 查看 `sessions`。若只有当前会话引用，调用 `PUT /api/session-profiles/:profileId`，只提交要改的字段。若配置由多个会话共用，确认用户要更新共用配置，还是为当前会话复制一份再改。`POST /api/channel-sessions/:dbSessionId/clone-profile` 会将当前会话切到新 profile，后续使用新的对话历史键。只有用户选择这个范围后才复制。直接 `PUT /api/channel-sessions/:dbSessionId` 只能修改会话名称、头像和 profile 绑定。
4. 修改后重新读取 `effective-config`，核对 `resolved` 中的实际值，并说明新设置从下一轮请求起使用。

| 用户意图 | 写入位置与内容 |
| --- | --- |
| 把我的工作目录改成某个目录 | 在 sbot 所在机器上确认目标绝对路径存在且为目录，再写入当前 profile 的 `workPath`。无效路径会让运行时回退到会话的资源目录 |
| 把我的智能体换成指定智能体 | 先用 `GET /api/agents` 找到唯一 ID，再更新当前 profile 的 `agentId` |
| 工作目录或智能体恢复默认 | 将当前 profile 的对应字段置为 `null`，回读继承到的频道值 |
| 修改当前智能体的模型、提示词、工具或技能 | 用 `resolved.agentId` 获取智能体配置，验证引用，再提交更新后的完整配置。该智能体的其他使用方也会读到新配置 |
| 把当前流程保存为专属技能 | 对 `resolved.agentId` 调用 `PUT /api/agents/:name/skills/:skillName`，提交包含 `name` 和 `description` 的完整 `SKILL.md`，再回读技能列表 |

改频道默认值时，用 `GET /api/settings` 读取 `channels[session.channelId]`，合并目标字段后提交完整频道配置到 `PUT /api/settings/channels/:id`。已有同字段覆盖的会话继续采用自己的值。

## 核心规则

1. 从 `<sbot-session>` 读取 `apiOrigin`，优先用该运行实例的 HTTP API 读写配置。API 可用时直接通过 API 操作。配置任务使用本指南和运行实例的 API；遇到未支持的能力或缺少参数时说明阻塞，只有用户要求排查实现时才搜索项目源码、构建产物或依赖。
2. 直接修改配置文件前先核对运行实例所在用户的 `~/.sbot` 目录。会话配置通过 HTTP API 写入。文件方式保存后根据配置项判断是否需要重启或重载。
3. 读取配置时掩码展示 `apiKey`、`cloudflareToken`、headers 里的 token、MCP env 中的 secret 等敏感值。
4. 改配置前先 `GET /api/settings` 或读对应 API，确认现有 id 和引用关系；不要凭名字猜 UUID。
5. 改完至少验证一次：重新 GET 对应 API，或确认相关缓存/服务状态已更新。
6. `PUT /api/agents/:id` 和标准 Settings CRUD 的 `PUT` 会整体替换配置。把修改合并进 API 读到的原值，保留其他字段。只向用户展示修改结果所需的字段。

## 运行目录

sbot 运行时配置目录是 `~/.sbot/`。处理配置问题时只需要围绕这个目录和对应 HTTP API 判断归属。

常见落点：

| 路径 | 归属 |
| --- | --- |
| `settings.json` | 全局配置白名单字段 |
| `settings.json.example` | 启动时覆盖生成的示例，不要改 |
| `mcp.json` | 全局 MCP，保存格式固定为 `{ "mcpServers": ... }` |
| `agents/<id>/agent.json` | Agent 配置主体，不含 `systemPrompt` |
| `agents/<id>/system-prompt.md` | Agent 的 system prompt |
| `agents/<id>/mcp.json` | Agent 专属 MCP |
| `agents/<id>/skills/` | Agent 专属 skills |
| `skills/` | 用户全局 skills |
| `savers/<saverId>/` | saver 历史数据 |
| `memories/<memoryId>/` | memoryProfile 的全局记忆；`workspaces/<pathHash>/` 下是按 workPath 隔离的记忆 |
| `agendas/<agendaId>/scheduled.db` | agendaProfile 的定时任务和触发历史 |
| `profiles/<threadId>/settings.json` | SessionService 的线程级设置，不等同于 Web profile 管理配置 |
| `database.sqlite` | channel session、session_profile、usage 等数据库表 |
| `plugins/` | 本地 channel plugin 扫描目录 |
| `prompts/` | 用户覆盖 prompt 的目录 |

## settings.json

`settings.json` 加载时只保留白名单字段；多余字段会被删除并回写。白名单：

`httpPort`, `httpUrl`, `autoApproveTools`, `autoApproveAllTools`, `startupCommands`, `maxImageSize`, `contextFileNames`, `models`, `savers`, `memoryProfiles`, `agendaProfiles`, `channels`, `plugins`

先用 `GET /api/settings` 读取总览；响应会包含 settings 和从 `agents/` 目录动态注入的 Agent 列表。挑选模型 ID 时用 `POST /api/models/available`，不要只靠记忆填写 provider 的模型名。

常用字段：

| 字段 | 说明 | 首选修改入口 |
| --- | --- | --- |
| `httpPort`, `httpUrl` | HTTP 监听端口和对外根 URL | `PUT /api/settings/general` |
| `maxImageSize` | 图片缩放阈值，按 max(width,height) 判断 | `PUT /api/settings/general` |
| `autoApproveTools`, `autoApproveAllTools` | 全局工具自动批准 | `PUT /api/settings/general` |
| `startupCommands` | 启动后顺序同步执行的命令 | `PUT /api/settings/general` |
| `contextFileNames` | workPath 向上扫描的上下文文件优先级；为空/未设时默认 `SBOT.md`, `AGENTS.md`，大小写不敏感 | `PUT /api/settings/general` |
| `models` | `Record<UUID, ModelConfig>`，模型配置 | `/api/settings/models` |
| `savers` | `Record<UUID, { name, type }>`，`type=file/sqlite/memory` | `/api/settings/savers` |
| `memoryProfiles` | 长期记忆模板，含 `enabled` 和共用模型 `writerModel` | `/api/settings/memoryProfiles` |
| `agendaProfiles` | 事项模板，含 `enabled`, `syncModel` | `/api/settings/agendaProfiles` |
| `channels` | channel 默认配置；内置 `web` 固定存在 | `/api/settings/channels` |
| `plugins` | 额外 channel plugin 包名或路径；另会扫描 `~/.sbot/plugins/*/index.js` | 通常需改文件或对应 UI |

`models`、`savers`、`memoryProfiles`、`agendaProfiles` 的 key 应是 UUID。`channels` 是 channelId，`POST /api/settings/channels` 会生成 UUID，内置 Web channel 使用固定 id `web`。

## 标准 Settings CRUD

这些 section 使用相同模式：

```http
POST   /api/settings/<section>
PUT    /api/settings/<section>/:id
DELETE /api/settings/<section>/:id
```

适用 section：

`models`, `savers`, `memoryProfiles`, `agendaProfiles`, `channels`

注意：

- `POST` 自动生成 UUID，不要手填 id，除非直接改文件。
- `models` 保存后会异步探测并保存 context window。
- `channels` 保存或删除后会 reload channel；删除 `web` 会被拒绝。
- 删除 `memoryProfiles` 会在无活实例时删除 `memories/<id>/`；有活实例时延迟到 teardown。
- 删除 `agendaProfiles` 会清理 agenda service/store/trigger engine。

## Agent 配置

Agent 不写在 `settings.json`。每个 Agent 是 `~/.sbot/agents/<id>/` 目录：

```text
agents/<id>/
  agent.json
  system-prompt.md
  mcp.json
  skills/
```

`<id>` 必须非空，不含路径非法字符和空白，且首尾不能是 `-`, `_`, `.`。

首选 API：

```http
GET    /api/agents
POST   /api/agents
GET    /api/agents/:id
PUT    /api/agents/:id
DELETE /api/agents/:id
```

字段按模式区分：

| 模式 | 必要/常用字段 |
| --- | --- |
| `single` | `name`, `type`, `model`, `systemPrompt`, `compactModel?`, `mcp?`, `mcpExclude?`, `mcpParams?`, `skills?`, `modelCallTimeout?`, `autoApprove*?`, `tags?` |
| `react` | single 工具字段 + `agents: { id, desc }[]`，其中 `id` 指向其他 Agent |
| `codex-cli` | `name`, `type`, `tags?`, `codexModel?`。填写 Codex 模型 ID 可覆盖本机 Codex CLI 的默认模型 |

旧 `generative` 配置需要先选择仍受支持的模式，再按该模式配置字段。迁移到 `single` 后应验证模型的流式调用与多模态输出。

`systemPrompt` 是 API 字段，但文件真源是 `system-prompt.md`。保存 Agent 时后端会把 `systemPrompt` 从 `agent.json` 拆出去；直接把 `systemPrompt` 塞进 `agent.json` 会在下次保存时消失。

## MCP

### 接入或启用 MCP

1. 「添加 MCP 工具」通常指接入提供这些工具的 MCP 服务器。用户说「当前客户端」「当前会话」或「当前智能体」时，通过会话的 `effective-config` 确认 `resolved.agentId`，使用该 Agent 的专属入口。这会影响使用同一 Agent 的会话。用户明确要求全局时使用全局入口。上下文无法确定服务器、连接参数或作用范围时，询问缺少的信息。`codex-cli` 类型的 Agent 使用本机 Codex CLI 的配置。
2. 先 GET 对应 MCP 列表，根据名称和连接配置确认是否已存在。全局服务器已存在且目标是让某个 Agent 使用它时，检查该 Agent 的 `mcp` 和 `mcpExclude`，需要时启用已有条目。若用户明确要求 Agent 专属配置，使用专属入口。
3. Streamable HTTP 使用 `type: "http"`；仅使用 Streamable HTTP 时设 `automaticSSEFallback: false`。`type: "sse"` 用于旧版 SSE，`type: "stdio"` 使用 `command` 和 `args`，可选 `env` 和 `cwd`。使用服务端要求的静态认证时配置 `headers`。
4. 用户要求 OAuth 时，保存 Streamable HTTP 配置并设置 `oauth: true`。用新增接口返回的配置 ID 调用同一范围的 `POST .../:id/oauth`，把 `data.url` 交给用户打开并在浏览器中授权。管理界面的「OAuth 授权」也可启动同一流程。登录和授权由用户完成。回读对应列表确认 `oauthAuthorized` 后调用 `details` 验证工具。OAuth 凭据由 sbot 后端保存并按配置共用，静态请求头中无需填写访问令牌。若远程部署，`httpUrl` 要设为用户浏览器可访问的 HTTPS 根地址，回调路径为 `/oauth/callback`。若授权服务不支持动态客户端注册，报告具体兼容性限制。
5. 新增接口的 body 是单个服务器配置对象，例如 `{"name":"docs","type":"http","url":"https://example.com/mcp","oauth":true}`，服务端分配 ID。回读成功表示配置已保存；`details` 返回空工具列表时，报告工具可用性尚未验证。展示结果时掩码处理请求头和环境变量中的凭据。
6. 通过 API 保存后，全局工具服务会刷新，原生 Agent 在下一轮请求创建时读取 MCP 配置。回到同一会话发起下一轮即可，正在执行的这一轮沿用该轮已加载的工具。

### 文件与 API

全局 MCP 文件为 `~/.sbot/mcp.json`，Agent 专属文件为 `~/.sbot/agents/<id>/mcp.json`。首次配置前文件可能尚未创建，API 可用时按列表和新增接口继续操作。

两种读取格式都兼容：

```json
{ "mcpServers": { "<id>": { "type": "stdio" } } }
```

或直接：

```json
{ "<id>": { "type": "stdio" } }
```

保存时会统一写成 `{ "mcpServers": ... }`。

API：

```http
GET    /api/mcp
POST   /api/mcp
PUT    /api/mcp/:id
DELETE /api/mcp/:id
GET    /api/mcp/:id/details
POST   /api/mcp/:id/oauth

GET    /api/agents/:name/mcp
POST   /api/agents/:name/mcp
PUT    /api/agents/:name/mcp/:id
DELETE /api/agents/:name/mcp/:id
GET    /api/agents/:name/mcp/:id/details
POST   /api/agents/:name/mcp/:id/oauth
```

全局 MCP 修改会 `refreshGlobalAgentToolService()`。Agent 专属 MCP 只影响该 Agent。Agent 的 `mcp` 字段从全局集合中筛选：`'*'` 表示全选，`mcpExclude` 只在 `'*'` 时生效；专属 `mcp.json` 对该 Agent 始终可见。

`builtin_command` 提供 `exec_command`、`write_stdin`、`apply_patch` 和 `view_image`。补丁采用 Git unified diff，相对于会话工作目录应用。`view_image` 用工作目录内的相对路径加载图片供视觉模型查看。`builtin_exa` 提供 `web_search_exa`。ReAct 用 `spawn_agent` 后台启动已配置的子 Agent，用 `wait_agent` 取结果，用 `send_input` 引导运行中的原生子 Agent，用 `close_agent` 取消任务。可用原 `taskId` 续接已保存的子会话。

`spawn_agent` 和 `send_input` 使用 `imagePaths` 把图片随指令交给子 Agent。会话附件使用消息中记录的完整 `filePath`，工作区图片使用相对于会话工作目录的路径。

## Skills

用户要求安装第三方技能时，默认把完整技能目录放到 `~/.sbot/skills` 下，结构为 `<技能目录名>/SKILL.md`。以运行环境中 `<user-skills-directory>` 给出的绝对路径为准，即使工作目录是 sbot 仓库，也不要写入源码的 `packages/backend/sbot/skills` 或打包产物的内置技能目录。

安装时保留 `SKILL.md` 引用的子目录和配套文件。只有用户明确要求专属或项目级安装时，才改用当前智能体的 `agents/<id>/skills` 或当前工作目录的 `.skills`。安装后检查 `SKILL.md` 的 `name` 和路径，配置技能时使用该名称；直接安装到用户目录后，管理界面的全局列表可能需要服务重启才能重新扫描。

全局 skill 可见来源不止 `~/.sbot/skills`。服务会扫描：

- 内置：随 sbot 安装包提供的内置 skills
- Agents：`~/.agents/skills`
- Claude Code：`~/.claude/skills`
- 全局：`~/.sbot/skills`

Agent 启用 `builtin_command` 后，可用 `exec_command` 读取 Skill 说明和运行脚本。运行时还会扫描：

- `~/.sbot/agents/<id>/skills`
- `<workPath>/.skills`，除非 channel/profile 设置 `disableWorkspaceSkills`

API：

```http
GET    /api/skills
DELETE /api/skills/:name

GET    /api/agents/:name/skills
PUT    /api/agents/:name/skills/:skillName
DELETE /api/agents/:name/skills/:skillName
```

`DELETE /api/skills/:name` 只删除 `~/.sbot/skills/<name>`，不会删内置、Agents 或 Claude Code 目录里的同名 skill。`PUT /api/agents/:name/skills/:skillName` 的 body 必须包含 `content`，写入 Agent 专属 `SKILL.md`。

Agent 的 `skills` 字段从全局 skill 集合中筛选：`'*'` 表示全选，数组表示按 skill name 选择。`skillsExclude` 只在 `'*'` 时有效。Agent 专属 skills 独立加载。新建 `single` 和 `react` 智能体时，未指定的 `mcp` 和 `skills` 默认使用 `'*'`。

## Channel、Session Profile、Web Profile

`channels` 在 `settings.json` 中保存 channel 默认值。`web` channel 是内置项，缺失时启动会自动补回。

`ChannelConfig` 常用字段：

`name`, `type`, `config`, `agent`, `saver`, `workPath`, `streamVerbose`, `autoApproveAllTools`, `disableWorkspaceContext`, `disableWorkspaceSkills`, `approvalTimeout`, `approvalTimeoutValue`, `askTimeout`, `askTimeoutMessage`, `intentFilterMode`, `intentModel`, `intentPrompt`, `intentThreshold`, `mergeWindow`, `memory`, `agenda`, `tools`, `triggerTools`

Session profile 不在 `settings.json`。它在 `database.sqlite` 的 `session_profile` 表中，字段值为 `null` 时沿用 channel 默认值。

相关 API：

```http
GET    /api/profiles
POST   /api/settings/profiles
PUT    /api/settings/profiles/:id
DELETE /api/settings/profiles/:id

GET    /api/channel-sessions
PUT    /api/channel-sessions/:id
POST   /api/channel-sessions/:id/clone-profile
POST   /api/channel-sessions/:id/detach-profile
GET    /api/channel-sessions/:id/effective-config

GET    /api/session-profiles
GET    /api/session-profiles/:id
POST   /api/session-profiles
PUT    /api/session-profiles/:id
DELETE /api/session-profiles/:id
```

`/api/settings/profiles` 是 Web 管理界面的入口，可创建 Web 会话并写入初始 profile 字段。通用的 profile 更新走 `PUT /api/session-profiles/:id`。该接口接受独立和可见 profile 的 ID，只更新请求中传入的字段。

## Memory 与 Agenda

配置模板在 `settings.json`：

```http
POST   /api/settings/memoryProfiles
PUT    /api/settings/memoryProfiles/:id
DELETE /api/settings/memoryProfiles/:id

POST   /api/settings/agendaProfiles
PUT    /api/settings/agendaProfiles/:id
DELETE /api/settings/agendaProfiles/:id
```

引用位置：

- `channels.<id>.memory` / `channels.<id>.agenda`
- `session_profile.memory` / `session_profile.agenda`

运行数据：

- memory：`~/.sbot/memories/<memoryId>/`（全局）+ `workspaces/<pathHash>/`（当前 workPath 独有）
- agenda：`~/.sbot/agendas/<agendaId>/scheduled.db` 保存定时任务与触发历史，内部同步队列使用 `scheduled.db.sync`。

`enabled: false` 表示引用可以存在，但运行时不启用。`memoryProfiles.writerModel` 指向 `models` 中的 UUID，供候选筛选和写入共用。频道仍只引用一个 memoryProfile；同一个 MemoryService 会同时读取全局记忆和当前 workPath 记忆，项目内容不会进入其他 workPath。未配置 workPath 的会话（包括普通 Web 对话）统一使用 `~/.sbot/workspace` 作为默认记忆工作区。

`agendaProfiles.syncModel` 省略时使用 `default-model`，默认语言模型可以编辑。事项同步支持创建、编辑和删除待办事项。明确要求清理全部时，删除当前模板在该回合结束时已有的待办事项，含已暂停的事项。AgendaSync 正常单次处理全部 Pending 条目；超出模型输入预算时复用同一个 `syncModel` 做意图分析，完整目录先本地相关性排序，再最多筛选 6 个紧凑卡片批次，最终 Writer 最多读取 20 条候选，不需要额外的 Selector 配置。

Agenda item 管理走：

```http
GET    /api/agendas?agendaId=<id>
POST   /api/agendas
PATCH  /api/agendas/:id
POST   /api/agendas/:id/complete
POST   /api/agendas/:id/cancel
POST   /api/agendas/:id/pause
POST   /api/agendas/:id/resume
POST   /api/agendas/:id/fire
GET    /api/agendas/:id/fires?agendaId=<id>
DELETE /api/agendas/:id
```

创建时必填一个 `schedule`。更新时可随任务提交 `schedule` 的变更，触发历史由任务 ID 查询。

## 直接写文件时的检查清单

仅在 API 不可用或用户明确要求时使用：

1. 先备份或至少读出原文件。
2. 保持 JSON 格式化为 2 空格缩进。
3. 不要新增 `settings.json` 白名单外字段。
4. 新增跨引用时先确认目标存在：model、saver、memoryProfile、agendaProfile、agent。
5. 改 Agent prompt 时写 `system-prompt.md`，不要写回 `agent.json.systemPrompt`。
6. 改 MCP 后优先调用对应 API 或重启，以刷新工具缓存。
7. 改 channel 后要 reload channel；API 会做，直接改文件不会做。
8. 改 `plugins` 或本地 plugin 后通常需要重启 channel/plugin loader。

## 常见排查

| 现象 | 重点检查 |
| --- | --- |
| `settings.json` 字段重启后消失 | 字段不在白名单 |
| 改了 JSON 但行为没变 | 绕过 API，内存缓存或 channel/MCP/skill 缓存未刷新 |
| 创建 Agent 报 `Invalid id` | id 含空白/路径非法字符，或首尾是 `-_.` |
| Agent prompt 为空 | 检查 `system-prompt.md` |
| MCP 工具没出现 | 先确认 `details` 能列出工具，再核对目标 Agent 的 MCP 选择与排除设置，并在同一会话发起下一轮 |
| memory/agenda 没启用 | profile 不存在、`enabled=false`，或 model 引用无效 |
| Web channel 删除后又出现 | `ensureWebChannel()` 会自动补回 |
