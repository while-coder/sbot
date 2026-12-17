"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.agendaServicePool = void 0;
exports.startupExtractAll = startupExtractAll;
const shared_1 = require("@sbot/shared");
const agent_agenda_1 = require("agent.agenda");
Object.defineProperty(exports, "agendaServicePool", { enumerable: true, get: function () { return agent_agenda_1.agendaServicePool; } });
const scorpio_ai_1 = require("scorpio.ai");
const Config_1 = require("../Core/Config");
const LoggerService_1 = require("../Core/LoggerService");
const AgendaRuntime_1 = require("./AgendaRuntime");
const DEFAULT_SYNC_PROMPT = "agenda/sync/default.txt";
const DEFAULT_SELECTOR_PROMPT = "agenda/sync/selector.txt";
const promptOverrideRoot = Config_1.config.getConfigPath("prompts", true);
const loadPrompt = (relPath) => (0, agent_agenda_1.loadAgendaPrompt)(relPath, promptOverrideRoot);
/**
 * sbot 侧 AgendaServicePool 适配层。
 *
 * Pool 单例已在 scorpio.ai 内创建，这里只负责注入 sbot 特有的解析逻辑：
 *   agendaId → AgendaServiceConfig（profile / store / trigger engine / extractor）。
 */
const resolveConfig = (agendaId) => {
    const profile = Config_1.config.getAgendaProfile(agendaId);
    if (!profile?.enabled)
        return null;
    const agendaStore = AgendaRuntime_1.agendaStorePool.get(agendaId);
    const triggerEngine = AgendaRuntime_1.agendaTriggerEnginePool.get(agendaId);
    const syncModelId = profile.syncModel?.trim() || shared_1.DEFAULT_MODEL_ID;
    let extractor;
    if (!Config_1.config.isModelPlaceholder(syncModelId)) {
        const extractorModel = Config_1.config.getModelService(syncModelId, true);
        if (!extractorModel) {
            throw new Error(`AgendaProfile "${agendaId}" syncModel "${syncModelId}" cannot be resolved`);
        }
        const sub = new scorpio_ai_1.ServiceContainer();
        sub.registerInstance(scorpio_ai_1.ILoggerService, { getLogger: (name) => LoggerService_1.LoggerService.getLogger(name) });
        sub.registerInstance(scorpio_ai_1.IModelService, extractorModel);
        sub.registerInstance(agent_agenda_1.T_AgendaName, profile.name);
        sub.registerInstance(agent_agenda_1.T_AgendaExtractorSystemPrompt, loadPrompt(DEFAULT_SYNC_PROMPT));
        sub.registerInstance(agent_agenda_1.T_AgendaSelectorSystemPrompt, loadPrompt(DEFAULT_SELECTOR_PROMPT));
        sub.registerSingleton(agent_agenda_1.IAgendaExtractor, agent_agenda_1.AgendaExtractor);
        extractor = sub.resolve(agent_agenda_1.IAgendaExtractor);
    }
    return {
        agendaName: profile.name,
        agendaStore,
        triggerEngine,
        extractor,
    };
};
agent_agenda_1.agendaServicePool.setResolver(resolveConfig);
agent_agenda_1.agendaServicePool.setLoggerService({ getLogger: (name) => LoggerService_1.LoggerService.getLogger(name) });
/**
 * 启动时对所有已启用的 agendaProfile 触发一次 forceExtract，消化上次进程残留的
 * pending 抽取队列。同步模型为未配置的占位模型时，暂不执行抽取。
 *
 * forceExtract 同步 acquire 并唤醒 drain，内部记录触发失败。
 * 启动时不阻塞主流程；进程启动时间不受 agenda profile 数量影响。
 */
function startupExtractAll() {
    const profiles = Config_1.config.settings.agendaProfiles ?? {};
    for (const [id, profile] of Object.entries(profiles)) {
        if (!profile?.enabled)
            continue;
        agent_agenda_1.agendaServicePool.forceExtract(id);
    }
}
