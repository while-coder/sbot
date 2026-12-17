import { DEFAULT_MODEL_ID } from "@sbot/shared";
import {
    agendaServicePool,
    type AgendaServiceConfigResolver,
    AgendaExtractor,
    IAgendaExtractor,
    T_AgendaExtractorSystemPrompt,
    T_AgendaName,
    T_AgendaSelectorSystemPrompt,
    loadAgendaPrompt,
} from "agent.agenda";
import {
    IModelService,
    ServiceContainer,
    ILoggerService,
} from "scorpio.ai";
import { config } from "../Core/Config";
import { LoggerService } from "../Core/LoggerService";
import { agendaStorePool, agendaTriggerEnginePool } from "./AgendaRuntime";

const DEFAULT_SYNC_PROMPT = "agenda/sync/default.txt";
const DEFAULT_SELECTOR_PROMPT = "agenda/sync/selector.txt";
const promptOverrideRoot = config.getConfigPath("prompts", true);

const loadPrompt = (relPath: string) => loadAgendaPrompt(relPath, promptOverrideRoot);

/**
 * sbot 侧 AgendaServicePool 适配层。
 *
 * Pool 单例已在 scorpio.ai 内创建，这里只负责注入 sbot 特有的解析逻辑：
 *   agendaId → AgendaServiceConfig（profile / store / trigger engine / extractor）。
 */
const resolveConfig: AgendaServiceConfigResolver = (agendaId) => {
    const profile = config.getAgendaProfile(agendaId);
    if (!profile?.enabled) return null;

    const agendaStore = agendaStorePool.get(agendaId);
    const triggerEngine = agendaTriggerEnginePool.get(agendaId);

    const syncModelId = profile.syncModel?.trim() || DEFAULT_MODEL_ID;
    let extractor: IAgendaExtractor | undefined;
    if (!config.isModelPlaceholder(syncModelId)) {
        const extractorModel = config.getModelService(syncModelId, true);
        if (!extractorModel) {
            throw new Error(`AgendaProfile "${agendaId}" syncModel "${syncModelId}" cannot be resolved`);
        }
        const sub = new ServiceContainer();
        sub.registerInstance(ILoggerService, { getLogger: (name: string) => LoggerService.getLogger(name) });
        sub.registerInstance(IModelService, extractorModel);
        sub.registerInstance(T_AgendaName, profile.name);
        sub.registerInstance(T_AgendaExtractorSystemPrompt, loadPrompt(DEFAULT_SYNC_PROMPT));
        sub.registerInstance(T_AgendaSelectorSystemPrompt, loadPrompt(DEFAULT_SELECTOR_PROMPT));
        sub.registerSingleton(IAgendaExtractor, AgendaExtractor);
        extractor = sub.resolve<IAgendaExtractor>(IAgendaExtractor);
    }

    return {
        agendaName: profile.name,
        agendaStore,
        triggerEngine,
        extractor,
    };
};

agendaServicePool.setResolver(resolveConfig);
agendaServicePool.setLoggerService({ getLogger: (name: string) => LoggerService.getLogger(name) });

/**
 * 启动时对所有已启用的 agendaProfile 触发一次 forceExtract，消化上次进程残留的
 * pending 抽取队列。同步模型为未配置的占位模型时，暂不执行抽取。
 *
 * forceExtract 同步 acquire 并唤醒 drain，内部记录触发失败。
 * 启动时不阻塞主流程；进程启动时间不受 agenda profile 数量影响。
 */
export function startupExtractAll(): void {
    const profiles = config.settings.agendaProfiles ?? {};
    for (const [id, profile] of Object.entries(profiles)) {
        if (!profile?.enabled) continue;
        agendaServicePool.forceExtract(id);
    }
}

export { agendaServicePool };
