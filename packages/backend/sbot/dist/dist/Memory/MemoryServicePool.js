"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.memoryServicePool = void 0;
exports.startupExtractAll = startupExtractAll;
const path_1 = __importDefault(require("path"));
const agent_memory_1 = require("agent.memory");
Object.defineProperty(exports, "memoryServicePool", { enumerable: true, get: function () { return agent_memory_1.memoryServicePool; } });
const Config_1 = require("../Core/Config");
const LoggerService_1 = require("../Core/LoggerService");
const DEFAULT_WRITER_PROMPT = "memory/writer/default.md";
const DEFAULT_SELECTOR_PROMPT = "memory/selector/default.md";
const DEFAULT_READ_PROMPT = "memory/reader/default.md";
const promptOverrides = Config_1.config.getConfigPath('prompts', true);
/**
 * sbot 侧 MemoryServicePool 适配层。
 *
 * Pool 单例已在 agent.memory 内创建，这里只负责注入 sbot 特有的解析逻辑：
 *   memoryId → MemoryServiceConfig（profile / model / prompt 文件）
 */
const resolveConfig = (memoryId) => {
    const profile = Config_1.config.getMemoryProfile(memoryId);
    if (!profile?.enabled)
        return null;
    if (!profile.writerModel) {
        throw new Error(`MemoryProfile "${memoryId}" missing writerModel`);
    }
    const modelId = profile.writerModel.trim();
    // 占位模型未填写时仍允许管理已存储的记忆，写入队列等模型就绪再处理。
    const writerModel = Config_1.config.getModelService(modelId, !Config_1.config.isModelPlaceholder(modelId));
    const memoryDir = Config_1.config.getMemoryPath(memoryId);
    return {
        memoryName: profile.name,
        memoryDir,
        dbPath: path_1.default.join(memoryDir, "memory.db"),
        writerModel,
        writerPrompt: (0, agent_memory_1.loadMemoryPrompt)(DEFAULT_WRITER_PROMPT, promptOverrides),
        selectorPrompt: (0, agent_memory_1.loadMemoryPrompt)(DEFAULT_SELECTOR_PROMPT, promptOverrides),
        readTemplate: (0, agent_memory_1.loadMemoryPrompt)(DEFAULT_READ_PROMPT, promptOverrides),
    };
};
agent_memory_1.memoryServicePool.setResolver(resolveConfig);
agent_memory_1.memoryServicePool.setLoggerService({ getLogger: (name) => LoggerService_1.LoggerService.getLogger(name) });
/**
 * 启动时对所有已启用的 memoryProfile 触发一次 forceExtract，把上次进程残留的
 * pending 抽取队列消化掉，避免依赖第一次对话或 admin 手动按钮。
 *
 * forceExtract 同步 acquire 并唤醒 drain，内部记录触发失败；启动时不等待后台 drain 完成。
 * 启动时不阻塞主流程；每个 profile 各自独立 build → 初始对账 → drain，
 * 进程启动时间不受 memory profile 数量影响。
 */
function startupExtractAll() {
    const profiles = Config_1.config.settings.memoryProfiles ?? {};
    for (const [id, profile] of Object.entries(profiles)) {
        if (!profile?.enabled)
            continue;
        agent_memory_1.memoryServicePool.forceExtract(id);
    }
}
