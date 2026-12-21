import os from "os";
import path from "path";
import fs from "fs";
import type { ModelConfig, MCPServers, IModelService, AgentSubNode } from "scorpio.ai";
import type { SaverProviderDefinition } from "scorpio.saver";
import { ModelProvider, ModelServiceFactory } from "scorpio.ai";
import type { ChannelDefaults } from "@sbot/shared";
import { registerBuiltInLlmProviders } from "./LlmProviders";
import { registerBuiltInSaverProviders } from "./SaverProviders";
export type { AgentSubNode } from "scorpio.ai";
import { DEFAULT_MODEL_ID, DEFAULT_PORT, SaverType, AgentMode, IntentFilterMode, SaverConfig, ChannelConfig, MemoryProfileConfig, AgendaProfileConfig, WEB_CHANNEL_ID, WEB_CHANNEL_TYPE } from "@sbot/shared";
export { DEFAULT_PORT, SaverType, AgentMode, IntentFilterMode, SaverConfig, ChannelConfig, MemoryProfileConfig, AgendaProfileConfig } from "@sbot/shared";

export const isDev = process.env.NODE_ENV === 'development';

const DEFAULT_AGENT_ID = 'default-agent';
const DEFAULT_SAVER_ID = 'default-saver';
const DEFAULT_MEMORY_ID = 'default-memory';
const DEFAULT_AGENDA_ID = 'default-agenda';

/**
 * session-only 端口覆盖（桌面启动器注入），优先级最高，绝不写入 settings.json
 */
export function envHttpPort(): number | undefined {
  const p = Number.parseInt(process.env.SBOT_HTTP_PORT ?? '', 10);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : undefined;
}

/**
 * ModelConfig 的命名扩展（key 为 UUID）
 */
export interface NamedModelConfig extends ModelConfig {
  name?: string;               // 显示名称（可选，便于识别）
}

/**
 * Agent 基础配置（所有模式共用的最小集）
 */
export interface BaseAgentEntry {
  name?: string;               // 显示名称（可选，便于识别）
  type: AgentMode;
  tags?: string[];             // 分类标签，便于在管理界面过滤
  autoApproveTools?: string[]; // 自动批准的工具列表（无需用户确认）
  autoApproveAllTools?: boolean; // 自动批准所有工具（无需用户确认）
}

/**
 * 带工具链的 Agent 配置（Single / ReAct 共用）
 */
export interface ToolAgentEntry extends BaseAgentEntry {
  systemPrompt?: string;       // 系统提示词（single 模式直接使用；react 模式注入所有子 Agent）
  model: string;               // 模型 UUID（single 模式为执行模型；react 模式为 Think 编排模型）
  compactModel?: string;       // 对话压缩模型 UUID（可选）
  mcp?: string[] | '*';        // MCP 服务器过滤列表（对应 mcp.json 中的 key）；"*" = 加载全部
  mcpExclude?: string[];       // 在 mcp = "*" 时排除掉指定 provider 名（对显式列表无效）
  mcpParams?: Record<string, Record<string, any>>; // 按 provider 名分组的参数；'*' 与显式列表均可使用
  skills?: string[] | '*';     // Skills 过滤列表（skill 名称）；"*" = 加载全部
  skillsExclude?: string[];    // 在 skills = "*" 时排除掉指定 skill 名（对显式列表无效）
  modelCallTimeout?: number;   // 单次模型调用超时（秒），不设置则不超时
}

/**
 * Single 模式 Agent 配置
 */
export interface SingleAgentEntry extends ToolAgentEntry {
  type: AgentMode.Single;
}

/**
 * ReAct 模式 Agent 配置
 */
export interface ReactAgentEntry extends ToolAgentEntry {
  type: AgentMode.ReAct;
  agents: AgentSubNode[];      // 子 Agent 引用列表（id 为目标 agent 的 UUID，name 为可选短标识，desc 为能力描述）
}

/**
 * Agent 配置条目（联合类型）
 */
export interface CodexCliAgentEntry extends BaseAgentEntry {
  type: AgentMode.CodexCli;
}

export type AgentEntry = SingleAgentEntry | ReactAgentEntry | CodexCliAgentEntry;

export function assertAgentModeAvailable(id: string, type: unknown): void {
  if (type != null && type !== '' && !Object.values(AgentMode).includes(type as AgentMode)) {
    throw Object.assign(new Error(`Agent "${id}" uses unsupported mode "${String(type)}". Choose Single, ReAct or Codex CLI.`), { status: 400 });
  }
}

export interface Settings {
  httpPort?: number;           // HTTP 服务监听端口，默认 5500
  httpUrl?: string;            // HTTP 服务对外访问的根 URL，默认 http://localhost:5500
  autoApproveTools?: string[]; // 全局自动批准的工具列表（无需用户确认）
  autoApproveAllTools?: boolean; // 全局自动批准所有工具（无需用户确认）
  startupCommands?: string[];  // 启动后立即执行的命令行列表，依次同步执行
  maxImageSize?: number;       // 图片最大尺寸（px），max(width,height) 超过此值时按比例缩小；不设置则不压缩
  contextFileNames?: string[]; // 工作目录上下文文件名列表（按优先级排列），不设置则使用默认 ['SBOT.md','sbot.md','AGENTS.md','agents.md']
  models?: Record<string, NamedModelConfig>;
  savers?: Record<string, SaverConfig>;
  /** Memory（skill 风格）配置 */
  memoryProfiles?: Record<string, MemoryProfileConfig>;
  agendaProfiles?: Record<string, AgendaProfileConfig>;
  channels?: Record<string, ChannelConfig>;
  plugins?: string[];
}

// Record<keyof Settings, true> 保证与接口同步：漏写或多写都会编译报错
const SETTINGS_KEYS: ReadonlySet<string> = new Set(Object.keys({
  httpPort: true, httpUrl: true, autoApproveTools: true, autoApproveAllTools: true,
  startupCommands: true, maxImageSize: true, contextFileNames: true,
  models: true, savers: true,
  memoryProfiles: true, agendaProfiles: true, channels: true,
  plugins: true,
} satisfies Record<keyof Settings, true>));

/**
 * 检查 agentId 是否合法：不含路径非法字符、不含空格、首尾无特殊字符、非空
 */
export function isValidAgentId(id: string): boolean {
  if (!id) return false;
  if (/[<>:"/\\|?*\x00-\x1f\s]/.test(id)) return false;
  if (/^[-_.]|[-_.]$/.test(id)) return false;
  return true;
}

class Config {
  /** 当前 HTTP 监听地址，仅在运行期使用。 */
  localApiOrigin?: string;
  private _configDir: string;
  private _settings: Settings = {};
  readonly pkg: { version: string; name: string; description: string; releasenoteEn?: string; releasenoteZh?: string };

  constructor() {
    registerBuiltInLlmProviders();
    registerBuiltInSaverProviders();
    this.pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));

    // 获取用户目录
    const userHome = os.homedir();
    this._configDir = path.join(userHome, isDev ? ".sbot-dev" : ".sbot");

    // 每次启动都生成示例配置文件
    this.createExampleSettings();

    // 加载配置文件
    this.loadSettings();
  }

  /**
   * 获取配置内容
   */
  get settings(): Settings {
    return this._settings;
  }

  /**
   * 根据名称获取模型配置
   * @param name 模型名称（对应 settings.models 中的 key）
   * @returns 模型配置，如果未配置则返回 undefined
   */
  getModel(id: string): ModelConfig | undefined {
    if (!this._settings.models) return undefined;
    return this._settings.models[id.trim()];
  }

  /**
   * 从 ~/.sbot/agents/<id>/ 目录读取单个 Agent 配置
   * 合并 system-prompt.md
   */
  private _readAgentDir(id: string): (AgentEntry & { id: string }) | null {
    const agentDir = path.join(this._configDir, 'agents', id);
    const agentJsonPath = path.join(agentDir, 'agent.json');
    if (!fs.existsSync(agentJsonPath)) return null;

    try {
      const entry = JSON.parse(fs.readFileSync(agentJsonPath, 'utf-8')) as AgentEntry;

      const promptPath = path.join(agentDir, 'system-prompt.md');
      if (entry.type !== AgentMode.CodexCli && fs.existsSync(promptPath)) {
        entry.systemPrompt = fs.readFileSync(promptPath, 'utf-8');
      }

      return { ...entry, id };
    } catch {
      return null;
    }
  }

  /**
   * 列出所有 Agent 目录配置
   */
  listAgents(): (AgentEntry & { id: string })[] {
    const agentsDir = path.join(this._configDir, 'agents');
    if (!fs.existsSync(agentsDir)) return [];

    const results: (AgentEntry & { id: string })[] = [];
    const entries = fs.readdirSync(agentsDir, { withFileTypes: true });

    for (const dirent of entries) {
      if (!dirent.isDirectory()) continue;
      const agent = this._readAgentDir(dirent.name);
      if (agent) results.push(agent);
    }

    return results.sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * 获取 Agent 配置
   */
  getAgent(id: string): AgentEntry & { id: string } {
    const trimmed = id.trim();
    const fromDir = this._readAgentDir(trimmed);
    if (fromDir) return fromDir;
    throw new Error(`Agent config "${id}" not found`);
  }

  /**
   * 保存 Agent 配置到目录
   */
  saveAgent(id: string, entry: any): void {
    assertAgentModeAvailable(id, entry.type || this._readAgentDir(id)?.type);
    const agentDir = this.getConfigPath(`agents/${id}`, true);

    // 提取并分离 systemPrompt
    const { systemPrompt, id: _id, maxHistoryRounds: _maxHistoryRounds, ...rest } = entry;

    // 写入 agent.json
    fs.writeFileSync(path.join(agentDir, 'agent.json'), JSON.stringify(rest, null, 2), 'utf-8');

    // 写入或删除 system-prompt.md
    const promptPath = path.join(agentDir, 'system-prompt.md');
    if (systemPrompt) {
      fs.writeFileSync(promptPath, systemPrompt, 'utf-8');
    } else if (fs.existsSync(promptPath)) {
      fs.unlinkSync(promptPath);
    }
  }

  /**
   * 删除 Agent 目录
   */
  deleteAgent(id: string): void {
    const agentDir = path.join(this._configDir, 'agents', id);
    fs.rmSync(agentDir, { recursive: true, force: true });
  }

  /**
   * 检查 Agent 目录是否存在
   */
  agentExists(id: string): boolean {
    const agentJsonPath = path.join(this._configDir, 'agents', id, 'agent.json');
    return fs.existsSync(agentJsonPath);
  }

  getSaver(id: string): SaverConfig | undefined {
    if (!this._settings.savers) return undefined;
    return this._settings.savers[id.trim()];
  }

  getChannel(id: string): ChannelConfig | undefined {
    if (!this._settings.channels) return undefined;
    return this._settings.channels[id.trim()];
  }

  getModelService(id: string | undefined, throwError = false): IModelService | undefined {
    if (!id) {
      if (throwError) throw new Error(`Model config "${id}" not found`);
      return undefined;
    }
    const modelConfig = this.getModel(id);
    if (!modelConfig) {
      if (throwError) throw new Error(`Model config "${id}" not found`);
      return undefined;
    }
    if (this.isModelPlaceholder(id)) {
      if (throwError) throw new Error('Configure the default language model in Settings before using it.');
      return undefined;
    }
    return ModelServiceFactory.getModelService(modelConfig);
  }

  isModelPlaceholder(id: string): boolean {
    const modelId = id.trim();
    if (modelId !== DEFAULT_MODEL_ID && modelId !== `sbot-${DEFAULT_MODEL_ID}`) return false;
    const model = this.getModel(modelId);
    return !!model && !model.model?.trim();
  }

  /**
   * 加载配置文件
   */
  private loadSettings(): void {
    const settingsPath = this.getConfigPath("settings.json");

    try {
      if (fs.existsSync(settingsPath)) {
        const content = fs.readFileSync(settingsPath, "utf-8");
        const raw = JSON.parse(content);
        let dirty = false;
        for (const key of Object.keys(raw)) {
          if (!SETTINGS_KEYS.has(key)) { delete raw[key]; dirty = true; }
        }
        for (const channel of Object.values(raw.channels ?? {})) {
          if (!channel || typeof channel !== "object") continue;
          if ("notes" in channel) { delete channel.notes; dirty = true; }
          if ("wikis" in channel) { delete channel.wikis; dirty = true; }
        }
        this._settings = raw;
        if (dirty) this.saveSettings();
      } else {
        // 创建默认配置文件
        this.createDefaultSettings(settingsPath);
      }
    } catch (error) {
      this._settings = {};
    }
  }

  getChannelDefaults(): ChannelDefaults {
    return {
      agent: this.agentExists(DEFAULT_AGENT_ID) ? DEFAULT_AGENT_ID : '',
      saver: this.getSaver(DEFAULT_SAVER_ID) ? DEFAULT_SAVER_ID : '',
      memory: this.getMemoryProfile(DEFAULT_MEMORY_ID) ? DEFAULT_MEMORY_ID : undefined,
      agenda: this.getAgendaProfile(DEFAULT_AGENDA_ID) ? DEFAULT_AGENDA_ID : undefined,
    };
  }

  private defaultAgentModelId(): string {
    const models = this._settings.models ?? {};
    if (!this.isModelPlaceholder(DEFAULT_MODEL_ID)) return DEFAULT_MODEL_ID;
    return Object.keys(models).find(id => models[id].model?.trim()) ?? DEFAULT_MODEL_ID;
  }

  bindDefaultAgentModel(model = this.defaultAgentModelId()): void {
    if (model === DEFAULT_MODEL_ID) return;
    const agent = this._readAgentDir(DEFAULT_AGENT_ID);
    if (agent && 'model' in agent && agent.model === DEFAULT_MODEL_ID) {
      this.saveAgent(DEFAULT_AGENT_ID, { ...agent, model });
    }
  }

  initializeDefaults(): void {
    const settings = this._settings;
    const models = settings.models ??= {};
    const savers = settings.savers ??= {};
    const memories = settings.memoryProfiles ??= {};
    const agendas = settings.agendaProfiles ??= {};
    let changed = false;
    if (!models[DEFAULT_MODEL_ID]) {
      models[DEFAULT_MODEL_ID] = {
        name: '默认语言模型',
        provider: ModelProvider.OpenAI,
        baseURL: 'https://api.openai.com/v1',
        apiKey: '',
        model: '',
      };
      changed = true;
    }
    if (!savers[DEFAULT_SAVER_ID]) {
      savers[DEFAULT_SAVER_ID] = { name: '默认对话存储', type: SaverType.File };
      changed = true;
    }
    if (!memories[DEFAULT_MEMORY_ID]) {
      memories[DEFAULT_MEMORY_ID] = { name: '默认长期记忆', enabled: true, writerModel: DEFAULT_MODEL_ID };
      changed = true;
    }
    if (!agendas[DEFAULT_AGENDA_ID]) {
      agendas[DEFAULT_AGENDA_ID] = { name: '默认事项', enabled: true, syncModel: DEFAULT_MODEL_ID };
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
        type: AgentMode.Single,
        model,
        mcp: '*',
        skills: '*',
      } satisfies SingleAgentEntry);
    } else {
      this.bindDefaultAgentModel(model);
    }

    const web = this.getChannel(WEB_CHANNEL_ID);
    const defaults = this.getChannelDefaults();
    if (web && (!web.agent || !web.saver)) {
      // 旧版内置 Web 频道会保留空的智能体，桌面端可能已为它选择了存储。
      if (!web.agent) {
        web.agent = defaults.agent;
        if (web.memory === undefined) web.memory = defaults.memory;
        if (web.agenda === undefined) web.agenda = defaults.agenda;
      }
      web.saver ||= defaults.saver;
      changed = true;
    }
    if (this.ensureWebChannel() || changed) this.saveSettings();
  }

  private ensureWebChannel(): boolean {
    const channels = this._settings.channels ??= {};
    if (!channels[WEB_CHANNEL_ID]) {
      channels[WEB_CHANNEL_ID] = {
        name: 'Web',
        type: WEB_CHANNEL_TYPE,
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
  getGlobalMcpServers(): MCPServers {
    const mcpConfigPath = this.getConfigPath("mcp.json");

    try {
      if (fs.existsSync(mcpConfigPath)) {
        const content = fs.readFileSync(mcpConfigPath, "utf-8");
        const parsed = JSON.parse(content);
        // 支持 mcpServers 或直接的服务器配置
        return (parsed.mcpServers || parsed) as MCPServers;
      }
    } catch (error) {
      // 读取失败时返回空对象
    }

    return {};
  }

  /**
   * 保存 MCP 服务器配置到 mcp.json
   */
  saveMcpServers(mcpServers: MCPServers): void {
    const mcpConfigPath = this.getConfigPath("mcp.json");
    fs.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers }, null, 2), "utf-8");
  }
  saveAgentMcpServers(agentName: string, mcpServers: MCPServers): void {
    const mcpConfigPath = this.getConfigPath(`agents/${agentName}/mcp.json`);
    fs.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers }, null, 2), "utf-8");
  }


  /**
   * 每次启动时生成示例配置文件 settings.json.example
   */
  private createExampleSettings(): void {
    const examplePath = this.getConfigPath("settings.json.example");

    const M1 = "10000000-0000-0000-0000-000000000001";
    const M2 = "10000000-0000-0000-0000-000000000002";
    const S1 = "30000000-0000-0000-0000-000000000001";

    const example: Settings = {
      startupCommands: ["echo 'sbot initializing...'"],
      savers: {
        [S1]: { name: "default", type: SaverType.Sqlite },
      },
      models: {
        [M1]: { name: "openai-gpt4",   provider: ModelProvider.OpenAI,     apiKey: "your-api-key", baseURL: "https://api.openai.com/v1",               model: "gpt-4" },
        [M2]: { name: "claude",         provider: ModelProvider.Anthropic,   apiKey: "your-api-key", baseURL: "https://api.anthropic.com",               model: "claude-3-opus-20240229" },
      },
    };

    try {
      fs.writeFileSync(examplePath, JSON.stringify(example, null, 2), "utf-8");
    } catch (error) {
      // 忽略错误
    }
  }



  /**
   * 创建默认配置文件
   */
  private createDefaultSettings(settingsPath: string): void {
    try {
      this._settings = {};
      fs.writeFileSync(settingsPath, JSON.stringify(this._settings, null, 2), "utf-8");
    } catch (error) {
      // 忽略错误
    }
  }

  /**
   * 保存当前配置到 settings.json
   */
  saveSettings(): void {
    const settingsPath = this.getConfigPath("settings.json");
    fs.writeFileSync(settingsPath, JSON.stringify(this._settings, null, 2), "utf-8");
  }

  /**
   * 重新加载配置文件
   */
  reloadSettings(): void {
    this.loadSettings();
    if (this.ensureWebChannel()) this.saveSettings();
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
  getConfigPath(pathSegment: string, isDirectory: boolean = false): string {
    const fullPath = path.join(this._configDir, pathSegment);

    // 确定需要创建的目录
    // 如果是目录，则创建该目录；如果是文件，则创建其父目录
    const dirToEnsure = isDirectory ? fullPath : path.dirname(fullPath);

    // 确保目录存在
    if (!fs.existsSync(dirToEnsure)) {
      fs.mkdirSync(dirToEnsure, { recursive: true });
    }

    return fullPath;
  }

  getHttpPort(): number {
    return envHttpPort() ?? this._settings.httpPort ?? DEFAULT_PORT;
  }

  setHttpPort(port: number): void {
    this._settings.httpPort = port;
    this.saveSettings();
  }

  getHttpUrl(): string {
    return (this._settings.httpUrl ?? `http://localhost:${this.getHttpPort()}`).replace(/\/$/, '');
  }

  getSkillsPath() {
    return this.getConfigPath("skills", true)
  }
  getAgentSkillsPath(agentName: string) {
    return this.getConfigPath(`agents/${agentName}/skills`, true)
  }
  getMemoryPath(memoryId: string) {
    return this.getConfigPath(`memories/${memoryId}`, true)
  }
  getAgendaPath(agendaId: string) {
    return this.getConfigPath(`agendas/${agendaId}`, true)
  }
  /** 会话黑板根目录；文件名 `{channelSessionId}.json` 由 agent.scratchpad 插件负责。 */
  getScratchpadDir() {
    return this.getConfigPath('scratchpad', true)
  }
  getMemoryProfile(id: string): MemoryProfileConfig | undefined {
    return this._settings.memoryProfiles?.[id.trim()];
  }
  getAgendaProfile(id: string): AgendaProfileConfig | undefined {
    return this._settings.agendaProfiles?.[id.trim()];
  }
  getAgentMcpServers(agentName: string): MCPServers {
    const mcpConfigPath = this.getConfigPath(`agents/${agentName}/mcp.json`);
    try {
      if (fs.existsSync(mcpConfigPath)) {
        const content = fs.readFileSync(mcpConfigPath, "utf-8");
        const parsed = JSON.parse(content);
        return (parsed.mcpServers || parsed) as MCPServers;
      }
    } catch (error) {
      // 读取失败时返回空对象
    }
    return {};
  }
  /**
   * 读取工作目录级 MCP 配置：`<workPath>/.mcp.json`
   * 支持 `{ mcpServers: {...} }` 或直接的服务器映射两种格式
   */
  getWorkspaceMcpServers(workPath: string): MCPServers {
    const mcpConfigPath = path.join(workPath, ".mcp.json");
    try {
      if (fs.existsSync(mcpConfigPath)) {
        const content = fs.readFileSync(mcpConfigPath, "utf-8");
        const parsed = JSON.parse(content);
        return (parsed.mcpServers || parsed) as MCPServers;
      }
    } catch (error) {
      // 读取失败时返回空对象
    }
    return {};
  }
  getSaverDir(saverId: string): string {
    return this.getConfigPath(`savers/${saverId}`, true)
  }

  getSaverThreadDir(saverId: string, threadId: string): string {
    return path.join(this.getSaverDir(saverId), threadId)
  }

  getSaverDBPath(saverId: string, threadId: string, ext: string): string {
    return path.join(this.getSaverThreadDir(saverId, threadId), `saver${ext}`)
  }

  getSaverStoragePath(saverId: string, threadId: string, provider?: SaverProviderDefinition): string | undefined {
    if (provider?.directoryName) {
      return path.join(this.getSaverThreadDir(saverId, threadId), provider.directoryName);
    }
    if (provider?.fileExtension) {
      return this.getSaverDBPath(saverId, threadId, provider.fileExtension);
    }
  }
}

export const config = new Config();
