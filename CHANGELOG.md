# Changelog

按版本记录 SBot Desktop、Server、VS Code 和内置 Admin 的更新。GitHub Release 使用对应的 `## <version>` 段落。

## 0.3.0

### Desktop、Server 和 VS Code

- 三个发行包统一版本号，可在同一个 GitHub Release 中分别下载，均包含 Admin Web 前端。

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
