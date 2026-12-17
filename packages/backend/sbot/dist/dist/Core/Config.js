"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.config = exports.isDev = exports.AgendaProfileConfig = exports.MemoryProfileConfig = exports.ChannelConfig = exports.SaverConfig = exports.IntentFilterMode = exports.AgentMode = exports.SaverType = exports.DEFAULT_PORT = void 0;
exports.envHttpPort = envHttpPort;
exports.assertAgentModeAvailable = assertAgentModeAvailable;
exports.isValidAgentId = isValidAgentId;
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const scorpio_ai_1 = require("scorpio.ai");
const LlmProviders_1 = require("./LlmProviders");
const SaverProviders_1 = require("./SaverProviders");
const shared_1 = require("@sbot/shared");
var shared_2 = require("@sbot/shared");
Object.defineProperty(exports, "DEFAULT_PORT", { enumerable: true, get: function () { return shared_2.DEFAULT_PORT; } });
Object.defineProperty(exports, "SaverType", { enumerable: true, get: function () { return shared_2.SaverType; } });
Object.defineProperty(exports, "AgentMode", { enumerable: true, get: function () { return shared_2.AgentMode; } });
Object.defineProperty(exports, "IntentFilterMode", { enumerable: true, get: function () { return shared_2.IntentFilterMode; } });
Object.defineProperty(exports, "SaverConfig", { enumerable: true, get: function () { return shared_2.SaverConfig; } });
Object.defineProperty(exports, "ChannelConfig", { enumerable: true, get: function () { return shared_2.ChannelConfig; } });
Object.defineProperty(exports, "MemoryProfileConfig", { enumerable: true, get: function () { return shared_2.MemoryProfileConfig; } });
Object.defineProperty(exports, "AgendaProfileConfig", { enumerable: true, get: function () { return shared_2.AgendaProfileConfig; } });
exports.isDev = process.env.NODE_ENV === 'development';
const DEFAULT_AGENT_ID = 'default-agent';
const DEFAULT_SAVER_ID = 'default-saver';
const DEFAULT_MEMORY_ID = 'default-memory';
const DEFAULT_AGENDA_ID = 'default-agenda';
/**
 * session-only 端口覆盖（桌面启动器注入），优先级最高，绝不写入 settings.json
 */
function envHttpPort() {
    const p = Number.parseInt(process.env.SBOT_HTTP_PORT ?? '', 10);
    return Number.isInteger(p) && p > 0 && p < 65536 ? p : undefined;
}
function assertAgentModeAvailable(id, type) {
    if (type != null && type !== '' && !Object.values(shared_1.AgentMode).includes(type)) {
        throw Object.assign(new Error(`Agent "${id}" uses unsupported mode "${String(type)}". Choose Single, ReAct or Codex CLI.`), { status: 400 });
    }
}
// Record<keyof Settings, true> 保证与接口同步：漏写或多写都会编译报错
const SETTINGS_KEYS = new Set(Object.keys({
    httpPort: true, httpUrl: true, autoApproveTools: true, autoApproveAllTools: true,
    startupCommands: true, maxImageSize: true, contextFileNames: true,
    models: true, savers: true,
    memoryProfiles: true, agendaProfiles: true, channels: true,
    plugins: true,
}));
/**
 * 检查 agentId 是否合法：不含路径非法字符、不含空格、首尾无特殊字符、非空
 */
function isValidAgentId(id) {
    if (!id)
        return false;
    if (/[<>:"/\\|?*\x00-\x1f\s]/.test(id))
        return false;
    if (/^[-_.]|[-_.]$/.test(id))
        return false;
    return true;
}
class Config {
    _configDir;
    _settings = {};
    pkg;
    constructor() {
        (0, LlmProviders_1.registerBuiltInLlmProviders)();
        (0, SaverProviders_1.registerBuiltInSaverProviders)();
        this.pkg = JSON.parse(fs_1.default.readFileSync(path_1.default.join(__dirname, '../../package.json'), 'utf8'));
        // 获取用户目录
        const userHome = os_1.default.homedir();
        this._configDir = path_1.default.join(userHome, exports.isDev ? ".sbot-dev" : ".sbot");
        // 每次启动都生成示例配置文件
        this.createExampleSettings();
        // 加载配置文件
        this.loadSettings();
    }
    /**
     * 获取配置内容
     */
    get settings() {
        return this._settings;
    }
    /**
     * 根据名称获取模型配置
     * @param name 模型名称（对应 settings.models 中的 key）
     * @returns 模型配置，如果未配置则返回 undefined
     */
    getModel(id) {
        if (!this._settings.models)
            return undefined;
        return this._settings.models[id.trim()];
    }
    /**
     * 从 ~/.sbot/agents/<id>/ 目录读取单个 Agent 配置
     * 合并 system-prompt.md
     */
    _readAgentDir(id) {
        const agentDir = path_1.default.join(this._configDir, 'agents', id);
        const agentJsonPath = path_1.default.join(agentDir, 'agent.json');
        if (!fs_1.default.existsSync(agentJsonPath))
            return null;
        try {
            const entry = JSON.parse(fs_1.default.readFileSync(agentJsonPath, 'utf-8'));
            const promptPath = path_1.default.join(agentDir, 'system-prompt.md');
            if (entry.type !== shared_1.AgentMode.CodexCli && fs_1.default.existsSync(promptPath)) {
                entry.systemPrompt = fs_1.default.readFileSync(promptPath, 'utf-8');
            }
            return { ...entry, id };
        }
        catch {
            return null;
        }
    }
    /**
     * 列出所有 Agent 目录配置
     */
    listAgents() {
        const agentsDir = path_1.default.join(this._configDir, 'agents');
        if (!fs_1.default.existsSync(agentsDir))
            return [];
        const results = [];
        const entries = fs_1.default.readdirSync(agentsDir, { withFileTypes: true });
        for (const dirent of entries) {
            if (!dirent.isDirectory())
                continue;
            const agent = this._readAgentDir(dirent.name);
            if (agent)
                results.push(agent);
        }
        return results.sort((a, b) => a.id.localeCompare(b.id));
    }
    /**
     * 获取 Agent 配置
     */
    getAgent(id) {
        const trimmed = id.trim();
        const fromDir = this._readAgentDir(trimmed);
        if (fromDir)
            return fromDir;
        throw new Error(`Agent config "${id}" not found`);
    }
    /**
     * 保存 Agent 配置到目录
     */
    saveAgent(id, entry) {
        assertAgentModeAvailable(id, entry.type || this._readAgentDir(id)?.type);
        const agentDir = this.getConfigPath(`agents/${id}`, true);
        // 提取并分离 systemPrompt
        const { systemPrompt, id: _id, maxHistoryRounds: _maxHistoryRounds, ...rest } = entry;
        // 写入 agent.json
        fs_1.default.writeFileSync(path_1.default.join(agentDir, 'agent.json'), JSON.stringify(rest, null, 2), 'utf-8');
        // 写入或删除 system-prompt.md
        const promptPath = path_1.default.join(agentDir, 'system-prompt.md');
        if (systemPrompt) {
            fs_1.default.writeFileSync(promptPath, systemPrompt, 'utf-8');
        }
        else if (fs_1.default.existsSync(promptPath)) {
            fs_1.default.unlinkSync(promptPath);
        }
    }
    /**
     * 删除 Agent 目录
     */
    deleteAgent(id) {
        const agentDir = path_1.default.join(this._configDir, 'agents', id);
        fs_1.default.rmSync(agentDir, { recursive: true, force: true });
    }
    /**
     * 检查 Agent 目录是否存在
     */
    agentExists(id) {
        const agentJsonPath = path_1.default.join(this._configDir, 'agents', id, 'agent.json');
        return fs_1.default.existsSync(agentJsonPath);
    }
    getSaver(id) {
        if (!this._settings.savers)
            return undefined;
        return this._settings.savers[id.trim()];
    }
    getChannel(id) {
        if (!this._settings.channels)
            return undefined;
        return this._settings.channels[id.trim()];
    }
    getModelService(id, throwError = false) {
        if (!id) {
            if (throwError)
                throw new Error(`Model config "${id}" not found`);
            return undefined;
        }
        const modelConfig = this.getModel(id);
        if (!modelConfig) {
            if (throwError)
                throw new Error(`Model config "${id}" not found`);
            return undefined;
        }
        if (this.isModelPlaceholder(id)) {
            if (throwError)
                throw new Error('Configure the default language model in Settings before using it.');
            return undefined;
        }
        return scorpio_ai_1.ModelServiceFactory.getModelService(modelConfig);
    }
    isModelPlaceholder(id) {
        const modelId = id.trim();
        if (modelId !== shared_1.DEFAULT_MODEL_ID && modelId !== `sbot-${shared_1.DEFAULT_MODEL_ID}`)
            return false;
        const model = this.getModel(modelId);
        return !!model && !model.model?.trim();
    }
    /**
     * 加载配置文件
     */
    loadSettings() {
        const settingsPath = this.getConfigPath("settings.json");
        try {
            if (fs_1.default.existsSync(settingsPath)) {
                const content = fs_1.default.readFileSync(settingsPath, "utf-8");
                const raw = JSON.parse(content);
                let dirty = false;
                for (const key of Object.keys(raw)) {
                    if (!SETTINGS_KEYS.has(key)) {
                        delete raw[key];
                        dirty = true;
                    }
                }
                for (const channel of Object.values(raw.channels ?? {})) {
                    if (!channel || typeof channel !== "object")
                        continue;
                    if ("notes" in channel) {
                        delete channel.notes;
                        dirty = true;
                    }
                    if ("wikis" in channel) {
                        delete channel.wikis;
                        dirty = true;
                    }
                }
                this._settings = raw;
                if (dirty)
                    this.saveSettings();
            }
            else {
                // 创建默认配置文件
                this.createDefaultSettings(settingsPath);
            }
        }
        catch (error) {
            this._settings = {};
        }
    }
    getChannelDefaults() {
        return {
            agent: this.agentExists(DEFAULT_AGENT_ID) ? DEFAULT_AGENT_ID : '',
            saver: this.getSaver(DEFAULT_SAVER_ID) ? DEFAULT_SAVER_ID : '',
            memory: this.getMemoryProfile(DEFAULT_MEMORY_ID) ? DEFAULT_MEMORY_ID : undefined,
            agenda: this.getAgendaProfile(DEFAULT_AGENDA_ID) ? DEFAULT_AGENDA_ID : undefined,
        };
    }
    defaultAgentModelId() {
        const models = this._settings.models ?? {};
        if (!this.isModelPlaceholder(shared_1.DEFAULT_MODEL_ID))
            return shared_1.DEFAULT_MODEL_ID;
        return Object.keys(models).find(id => models[id].model?.trim()) ?? shared_1.DEFAULT_MODEL_ID;
    }
    bindDefaultAgentModel(model = this.defaultAgentModelId()) {
        if (model === shared_1.DEFAULT_MODEL_ID)
            return;
        const agent = this._readAgentDir(DEFAULT_AGENT_ID);
        if (agent && 'model' in agent && agent.model === shared_1.DEFAULT_MODEL_ID) {
            this.saveAgent(DEFAULT_AGENT_ID, { ...agent, model });
        }
    }
    initializeDefaults() {
        const settings = this._settings;
        const models = settings.models ??= {};
        const savers = settings.savers ??= {};
        const memories = settings.memoryProfiles ??= {};
        const agendas = settings.agendaProfiles ??= {};
        let changed = false;
        if (!models[shared_1.DEFAULT_MODEL_ID]) {
            models[shared_1.DEFAULT_MODEL_ID] = {
                name: '默认语言模型',
                provider: scorpio_ai_1.ModelProvider.OpenAI,
                baseURL: 'https://api.openai.com/v1',
                apiKey: '',
                model: '',
            };
            changed = true;
        }
        if (!savers[DEFAULT_SAVER_ID]) {
            savers[DEFAULT_SAVER_ID] = { name: '默认对话存储', type: shared_1.SaverType.File };
            changed = true;
        }
        if (!memories[DEFAULT_MEMORY_ID]) {
            memories[DEFAULT_MEMORY_ID] = { name: '默认长期记忆', enabled: true, writerModel: shared_1.DEFAULT_MODEL_ID };
            changed = true;
        }
        if (!agendas[DEFAULT_AGENDA_ID]) {
            agendas[DEFAULT_AGENDA_ID] = { name: '默认事项', enabled: true, syncModel: shared_1.DEFAULT_MODEL_ID };
            changed = true;
        }
        const model = this.defaultAgentModelId();
        if (!this.agentExists(DEFAULT_AGENT_ID)) {
            this.saveAgent(DEFAULT_AGENT_ID, {
                name: '通用助手',
                systemPrompt: `你是 sbot 的通用助手，帮助用户解决编程问题和处理日常事务。

- 用简洁、准确的中文回答，技术术语和代码保留原文。
- 先理解用户意图，必要时追问澄清。不确定的内容如实说明。
- 编程时先了解现有代码，定位问题根因，给出可运行、易维护的方案并验证结果。
- 整理信息、撰写文案、规划日程和归纳总结时，重点先行，按需要使用列表或表格。`,
                type: shared_1.AgentMode.Single,
                model,
                mcp: ['builtin_command', 'builtin_exa'],
            });
        }
        else {
            this.bindDefaultAgentModel(model);
        }
        const web = this.getChannel(shared_1.WEB_CHANNEL_ID);
        const defaults = this.getChannelDefaults();
        if (web && (!web.agent || !web.saver)) {
            // 旧版内置 Web 频道会保留空的智能体，桌面端可能已为它选择了存储。
            if (!web.agent) {
                web.agent = defaults.agent;
                if (web.memory === undefined)
                    web.memory = defaults.memory;
                if (web.agenda === undefined)
                    web.agenda = defaults.agenda;
            }
            web.saver ||= defaults.saver;
            changed = true;
        }
        if (this.ensureWebChannel() || changed)
            this.saveSettings();
    }
    ensureWebChannel() {
        const channels = this._settings.channels ??= {};
        if (!channels[shared_1.WEB_CHANNEL_ID]) {
            channels[shared_1.WEB_CHANNEL_ID] = {
                name: 'Web',
                type: shared_1.WEB_CHANNEL_TYPE,
                config: {},
                ...this.getChannelDefaults(),
            };
            return true;
        }
        return false;
    }
    /**
     * 获取 MCP 服务器配置（每次都实时读取 mcp.json 文件）
     */
    getGlobalMcpServers() {
        const mcpConfigPath = this.getConfigPath("mcp.json");
        try {
            if (fs_1.default.existsSync(mcpConfigPath)) {
                const content = fs_1.default.readFileSync(mcpConfigPath, "utf-8");
                const parsed = JSON.parse(content);
                // 支持 mcpServers 或直接的服务器配置
                return (parsed.mcpServers || parsed);
            }
        }
        catch (error) {
            // 读取失败时返回空对象
        }
        return {};
    }
    /**
     * 保存 MCP 服务器配置到 mcp.json
     */
    saveMcpServers(mcpServers) {
        const mcpConfigPath = this.getConfigPath("mcp.json");
        fs_1.default.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers }, null, 2), "utf-8");
    }
    saveAgentMcpServers(agentName, mcpServers) {
        const mcpConfigPath = this.getConfigPath(`agents/${agentName}/mcp.json`);
        fs_1.default.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers }, null, 2), "utf-8");
    }
    /**
     * 每次启动时生成示例配置文件 settings.json.example
     */
    createExampleSettings() {
        const examplePath = this.getConfigPath("settings.json.example");
        const M1 = "10000000-0000-0000-0000-000000000001";
        const M2 = "10000000-0000-0000-0000-000000000002";
        const S1 = "30000000-0000-0000-0000-000000000001";
        const example = {
            startupCommands: ["echo 'sbot initializing...'"],
            savers: {
                [S1]: { name: "default", type: shared_1.SaverType.Sqlite },
            },
            models: {
                [M1]: { name: "openai-gpt4", provider: scorpio_ai_1.ModelProvider.OpenAI, apiKey: "your-api-key", baseURL: "https://api.openai.com/v1", model: "gpt-4" },
                [M2]: { name: "claude", provider: scorpio_ai_1.ModelProvider.Anthropic, apiKey: "your-api-key", baseURL: "https://api.anthropic.com", model: "claude-3-opus-20240229" },
            },
        };
        try {
            fs_1.default.writeFileSync(examplePath, JSON.stringify(example, null, 2), "utf-8");
        }
        catch (error) {
            // 忽略错误
        }
    }
    /**
     * 创建默认配置文件
     */
    createDefaultSettings(settingsPath) {
        try {
            this._settings = {};
            fs_1.default.writeFileSync(settingsPath, JSON.stringify(this._settings, null, 2), "utf-8");
        }
        catch (error) {
            // 忽略错误
        }
    }
    /**
     * 保存当前配置到 settings.json
     */
    saveSettings() {
        const settingsPath = this.getConfigPath("settings.json");
        fs_1.default.writeFileSync(settingsPath, JSON.stringify(this._settings, null, 2), "utf-8");
    }
    /**
     * 重新加载配置文件
     */
    reloadSettings() {
        this.loadSettings();
        if (this.ensureWebChannel())
            this.saveSettings();
    }
    /**
     * 获取配置目录下的文件或目录路径，自动确保父目录存在
     * @param pathSegment 文件名或路径（支持多层目录，如 "logs/app.log" 或 "cache/images/thumb.png"）
     * @param isDirectory 是否为目录路径（默认 false，即文件路径）
     * @returns 完整的文件或目录路径
     *
     * @example
     * // 获取文件路径，自动创建父目录
     * config.getConfigPath("settings.json")  // ~/.sbot/settings.json
     * config.getConfigPath("logs/app.log")   // ~/.sbot/logs/app.log (自动创建 logs 目录)
     *
     * // 获取目录路径，自动创建该目录
     * config.getConfigPath("cache", true)  // ~/.sbot/cache (自动创建)
     * config.getConfigPath("data/images", true)  // ~/.sbot/data/images (自动创建多层目录)
     */
    getConfigPath(pathSegment, isDirectory = false) {
        const fullPath = path_1.default.join(this._configDir, pathSegment);
        // 确定需要创建的目录
        // 如果是目录，则创建该目录；如果是文件，则创建其父目录
        const dirToEnsure = isDirectory ? fullPath : path_1.default.dirname(fullPath);
        // 确保目录存在
        if (!fs_1.default.existsSync(dirToEnsure)) {
            fs_1.default.mkdirSync(dirToEnsure, { recursive: true });
        }
        return fullPath;
    }
    getHttpPort() {
        return envHttpPort() ?? this._settings.httpPort ?? shared_1.DEFAULT_PORT;
    }
    setHttpPort(port) {
        this._settings.httpPort = port;
        this.saveSettings();
    }
    getHttpUrl() {
        return (this._settings.httpUrl ?? `http://localhost:${this.getHttpPort()}`).replace(/\/$/, '');
    }
    getSkillsPath() {
        return this.getConfigPath("skills", true);
    }
    getAgentSkillsPath(agentName) {
        return this.getConfigPath(`agents/${agentName}/skills`, true);
    }
    getMemoryPath(memoryId) {
        return this.getConfigPath(`memories/${memoryId}`, true);
    }
    getAgendaPath(agendaId) {
        return this.getConfigPath(`agendas/${agendaId}`, true);
    }
    /** 会话黑板根目录；文件名 `{channelSessionId}.json` 由 agent.scratchpad 插件负责。 */
    getScratchpadDir() {
        return this.getConfigPath('scratchpad', true);
    }
    getMemoryProfile(id) {
        return this._settings.memoryProfiles?.[id.trim()];
    }
    getAgendaProfile(id) {
        return this._settings.agendaProfiles?.[id.trim()];
    }
    getAgentMcpServers(agentName) {
        const mcpConfigPath = this.getConfigPath(`agents/${agentName}/mcp.json`);
        try {
            if (fs_1.default.existsSync(mcpConfigPath)) {
                const content = fs_1.default.readFileSync(mcpConfigPath, "utf-8");
                const parsed = JSON.parse(content);
                return (parsed.mcpServers || parsed);
            }
        }
        catch (error) {
            // 读取失败时返回空对象
        }
        return {};
    }
    /**
     * 读取工作目录级 MCP 配置：`<workPath>/.mcp.json`
     * 支持 `{ mcpServers: {...} }` 或直接的服务器映射两种格式
     */
    getWorkspaceMcpServers(workPath) {
        const mcpConfigPath = path_1.default.join(workPath, ".mcp.json");
        try {
            if (fs_1.default.existsSync(mcpConfigPath)) {
                const content = fs_1.default.readFileSync(mcpConfigPath, "utf-8");
                const parsed = JSON.parse(content);
                return (parsed.mcpServers || parsed);
            }
        }
        catch (error) {
            // 读取失败时返回空对象
        }
        return {};
    }
    getSaverDir(saverId) {
        return this.getConfigPath(`savers/${saverId}`, true);
    }
    getSaverThreadDir(saverId, threadId) {
        return path_1.default.join(this.getSaverDir(saverId), threadId);
    }
    getSaverDBPath(saverId, threadId, ext) {
        return path_1.default.join(this.getSaverThreadDir(saverId, threadId), `saver${ext}`);
    }
}
exports.config = new Config();
