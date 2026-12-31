# Changelog

按版本记录 SBot Desktop、Server、VS Code 和内置 Admin 的更新。GitHub Release 使用对应的 `## <version>` 段落。

## 1.0.1

日程提醒可以单独指定通知渠道，聊天回复仍发回原会话。即使聊天渠道只支持被动回复，也能通过 Webhook 或 MCP 接收提醒。

### Desktop

- 打开管理页或重试加载时，桌面端会检查本地服务状态，必要时自动重启服务。

### Server

- 新增 Webhook 和 MCP 通知渠道。MCP 可调用全局服务中的指定工具，按 JSON 模板填入提醒正文。
- 智能体可跨渠道搜索已有会话，在支持的渠道查询联系人、群聊和群成员，并经确认后发送消息或文件。飞书默认以应用身份发送，也可按用户要求使用已授权的个人账号。
- 微信渠道会加密保存会话上下文，服务重启后可恢复。若缺少上下文，发送时会提示先在微信中给 ClawBot 发一条消息。

### Admin

- 渠道管理页分为「聊天渠道」和「通知渠道」，可查看各渠道是否支持主动通知、设置日程通知目标并发送测试通知。
- 飞书个人账号授权入口移至飞书渠道设置。每个渠道可独立登录一个个人账号并选择授权范围。

### VS Code

- 调整聊天面板的脚本加载方式，支持加载 ES 模块及其依赖。

## 1.0.0

SBot Desktop、Server 和 VS Code 扩展从本版起共用版本号。三个安装包均包含 Admin Web 前端，可在同一个 GitHub Release 页面分别下载。

### Desktop

- 新增 Windows、macOS 和 Linux 桌面应用，内置本地 SBot Server。首次启动时可按引导配置模型并开始对话。
- 在设置中可直接打开 Admin 管理页，也可开启局域网访问，设置连接端口和访问密码。
- 支持应用内更新。启动时自动检查新版本，也可在「设置 → 关于」查看更新说明、下载并安装更新。

### Server

- 支持从对话中提取待办事项。按间隔重复的任务可指定星期、时段和时区，例如仅在工作日的办公时间提醒。
- 支持通过 OAuth 授权连接 MCP 服务。
- 智能体等待用户回答时，也可以停止当前任务。

### Admin

- 新增飞书账号授权页面，可在浏览器中完成授权并查看连接状态。
- 移除在线技能商店入口。仍可在技能管理页搜索和管理已安装的技能。

### VS Code

- 聊天面板支持查看附件，智能体提问时可以直接停止当前任务。
- 发送消息前检查服务器连接状态，断线时可及时发现消息未发出。

## 0.3.0

### Server

本次主要更新如下：

#### 新增

1. 新增图片输入（视觉）支持：支持图片的模型可直接在对话中收发图片；是否支持会按模型目录自动判断，也可在模型配置中显式声明，未收录的模型会自动降级为文本处理并给出提示。
2. 管理后台模型列表展示模型能力标识（如图片输入），模型支持情况一目了然。

#### 优化

1. 模型接入层重构：OpenAI、Gemini、Anthropic、Ollama 等渠道改为官方原生 SDK 直连，减少中间层依赖，行为与各官方接口保持一致。
2. MCP 工具改为官方原生 SDK 接入，连接更稳定，并支持断线自动恢复。
3. 更好的网关兼容性：兼容仅支持新版 Token 参数的 OpenAI 接口及各类 OpenAI / Anthropic 网关，第三方中转服务开箱可用。
4. 更新内置模型库，新增模型可被自动识别；模型与嵌入模型列表及配置项同步整理。
5. 渠道日志统一加前缀，多渠道运行时更易区分日志来源。
6. 优化 upgrade 命令的执行流程与提示。

#### 修复

1. 修复使用 OpenAI Responses 接口的模型对话内容重复的问题。
2. 修复新版 OpenAI 接口 Token 参数不兼容导致请求失败的问题。
3. 修复不支持图片输入的模型收到图片时报错的问题，现会自动降级并提示。

This release includes the following main changes:

#### Added

1. Added image input (vision) support: models that accept images can now exchange them directly in conversations. Support is detected automatically from the model catalog and can be overridden per model in its configuration; unsupported models gracefully fall back to text handling with a notice.
2. The model list in the Admin UI now shows capability badges (such as image input), making model support easy to see at a glance.

#### Improved

1. Reworked the model integration layer: OpenAI, Gemini, Anthropic, and Ollama channels now use the official native SDKs, reducing intermediate dependencies and aligning behavior with the official APIs.
2. MCP tools now connect through the official native SDK with more stable connections and automatic recovery after disconnects.
3. Better gateway compatibility: supports OpenAI endpoints that only accept the new token parameter, as well as various OpenAI and Anthropic gateways, so third-party proxies work out of the box.
4. Updated the built-in model catalog so new models are recognized automatically; model and embedding lists and their configuration options have been tidied up accordingly.
5. Channel logs now carry a unified prefix, making it easier to tell sources apart when multiple channels run at once.
6. Improved the upgrade command's execution flow and feedback.

#### Fixed

1. Fixed duplicated conversation content when using models via the OpenAI Responses API.
2. Fixed request failures caused by the new OpenAI token parameter not being accepted.
3. Fixed errors when an image was sent to a model without image support; it now falls back gracefully with a notice.

## 0.0.4

### 功能优化

1. 聊天页的智能体和会话存储选择器统一为一致的下拉交互，配置选择更清晰。
2. 统一桌面 App、Web、CLI 和 VS Code 插件的消息与附件格式，提升文本、图片和文件在不同客户端之间的兼容性。

### 修复

1. 修复部分包含图片或文件的消息在不同客户端之间传递时可能无法正确识别的问题。

## 0.0.3

### 功能优化

1. 子任务执行过程中就可以打开思考过程查看，内容会实时刷新，不必等子任务结束。
2. 工具调用行会直接显示子任务正在进行中，点一下即可进入对应的思考过程，不用先展开详情。
3. 工具调用的一行摘要会挑选有区分度的参数展示，同一屏里多次调用同一个工具也能区分开。
4. 工具调用详情展开时不再发生宽度跳变，并带有展开动画。
5. 思考过程实时刷新时只在已经贴底时自动滚动，向上翻阅历史不会被新内容打断。

## 0.0.2

### 功能优化

1. 桌面 App 和 VS Code 插件的服务器切换体验更加一致，切换本机或远程服务器更方便。
2. 远程服务器配置支持 HTTPS，适合连接启用安全访问的 sbot 服务。
3. VS Code 插件补齐文件下载、终端连接等能力，插件内的聊天体验更完整。
4. 聊天界面、输入框和文件浏览体验进一步优化，日常使用更顺手。
5. Android 端启动失败时会显示具体错误，排查连接或运行环境问题更直接。
6. 移动端不再弹出桌面更新检查，减少无效提示。

### 修复

1. 修复桌面 App 检查到新版本时可能提示更新失败的问题。

## 0.0.1

- 初始版本
