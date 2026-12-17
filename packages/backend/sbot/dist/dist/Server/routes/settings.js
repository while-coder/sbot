"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingsRoutes = exports.SettingsRoutes = void 0;
const crypto_1 = require("crypto");
const scorpio_ai_1 = require("scorpio.ai");
const scorpio_llm_1 = require("scorpio.llm");
const _llmInfoCompat = {};
const Config_1 = require("../../Core/Config");
const Database_1 = require("../../Core/Database");
const ChannelDataService_1 = require("../../Session/ChannelDataService");
const ChannelManager_1 = require("../../Channel/ChannelManager");
const shared_1 = require("@sbot/shared");
const settingsCrud_1 = require("../helpers/settingsCrud");
const utils_1 = require("../../utils");
const agents_1 = require("./agents");
class SettingsRoutes {
    register(app, ctx) {
        app.get('/api/settings', (0, utils_1.api)(() => ctx.settingsWithAgents()));
        app.put('/api/settings/general', (0, utils_1.api)(req => {
            const { httpPort, httpUrl, maxImageSize, autoApproveTools, autoApproveAllTools, startupCommands, contextFileNames } = req.body;
            if (httpPort !== undefined)
                Config_1.config.settings.httpPort = httpPort || undefined;
            if (httpUrl !== undefined)
                Config_1.config.settings.httpUrl = httpUrl || undefined;
            if (maxImageSize !== undefined) {
                Config_1.config.settings.maxImageSize = maxImageSize || undefined;
                (0, scorpio_ai_1.setMaxImageSize)(Config_1.config.settings.maxImageSize);
            }
            if (autoApproveTools !== undefined)
                Config_1.config.settings.autoApproveTools = autoApproveTools;
            if (autoApproveAllTools !== undefined)
                Config_1.config.settings.autoApproveAllTools = autoApproveAllTools;
            if (startupCommands !== undefined)
                Config_1.config.settings.startupCommands = startupCommands;
            if (contextFileNames !== undefined) {
                if (!Array.isArray(contextFileNames))
                    (0, utils_1.throwBad)('contextFileNames must be an array');
                const cleaned = contextFileNames
                    .map(s => typeof s === 'string' ? s.trim() : '')
                    .filter(Boolean);
                Config_1.config.settings.contextFileNames = cleaned.length > 0 ? cleaned : undefined;
            }
            Config_1.config.saveSettings();
            return ctx.settingsWithAgents();
        }));
        app.get('/api/llm-providers', (0, utils_1.api)(() => scorpio_llm_1.llmProviderRegistry.listModelProviders()));
        // 模型候选列表：查 models.dev 目录快照（同步、无需 apiKey / baseURL）
        app.post('/api/models/available', (0, utils_1.api)(() => (0, scorpio_llm_1.listCatalogModels)()));
        // 查询模型能力的自动判断结果（不含用户覆盖），admin「自动」模式下展示实际生效值
        app.post('/api/models/llm-info', (0, utils_1.api)(req => {
            const { provider, model } = req.body;
            if (!model)
                (0, utils_1.throwBad)('model is required');
            return (0, scorpio_llm_1.getLLMInfo)(String(model), provider);
        }));
        // 模型连通性测试：用当前提交的配置（可未保存）发一次最小请求，纯探测、不缓存不落盘
        app.post('/api/models/test', (0, utils_1.api)(async (req) => {
            const cfg = req.body;
            if (!cfg?.model)
                (0, utils_1.throwBad)('model is required');
            const service = scorpio_ai_1.ModelServiceFactory.getModelService(cfg);
            try {
                const t0 = Date.now();
                const reply = await service.invoke('ping', {
                    signal: AbortSignal.timeout(30_000),
                });
                return {
                    ok: true,
                    latencyMs: Date.now() - t0,
                    preview: (typeof reply.content === 'string' ? reply.content : '').slice(0, 120),
                };
            }
            finally {
                await service.dispose();
            }
        }));
        const getSettings = () => ctx.settingsWithAgents();
        settingsCrud_1.settingsCrudHelper.register(app, 'models', {
            label: 'Model',
            getSettings,
            beforeDelete: id => { if (id === shared_1.DEFAULT_MODEL_ID)
                (0, utils_1.throwBad)('Cannot delete the default language model'); },
            afterSave: () => Config_1.config.bindDefaultAgentModel(),
        });
        settingsCrud_1.settingsCrudHelper.register(app, 'savers', { label: 'Saver config', getSettings });
        settingsCrud_1.settingsCrudHelper.register(app, 'memoryProfiles', {
            label: 'Memory profile',
            checkOnDelete: true,
            getSettings,
            // 配置变更（writerModel / prompt 等）不强制丢弃缓存实例 —— 那会让同 id 同时跑两个
            // live MemoryService，破坏 store 数据。已 acquire 的实例继续吃旧配置，等 refCount
            // 归零自然 evict，下次 acquire 才拿新配置。
            //
            // 走 beforeDelete 而不是 afterDelete —— markForDeletion 内部 acquire 需要 resolver
            // 仍能解析 profile 配置；afterDelete 时 config 已被删，acquire 会 throw。
            // markForDeletion 已包含 cache miss / hit 两种情况下的 deleteAll 触发，无需 fallback。
            beforeDelete: async (id) => {
                const { memoryServicePool } = await Promise.resolve().then(() => __importStar(require('../../Memory/MemoryServicePool')));
                await memoryServicePool.markForDeletion(id);
            },
        });
        settingsCrud_1.settingsCrudHelper.register(app, 'agendaProfiles', {
            label: 'Agenda profile',
            checkOnDelete: true,
            getSettings,
            afterDelete: async (id) => {
                const { agendaStorePool, agendaTriggerEnginePool } = await Promise.resolve().then(() => __importStar(require('../../Agenda')));
                agendaTriggerEnginePool.remove(id);
                try {
                    await agendaStorePool.get(id).deleteAll();
                }
                catch { }
                agendaStorePool.remove(id);
            },
        });
        agents_1.agentRoutes.register(app, ctx);
        settingsCrud_1.settingsCrudHelper.register(app, 'channels', {
            label: 'Channel',
            checkOnUpdate: true,
            checkOnDelete: true,
            beforeDelete: (id) => { if (id === shared_1.WEB_CHANNEL_ID)
                (0, utils_1.throwBad)('Cannot delete built-in web channel'); },
            afterDelete: async (id) => {
                await ChannelDataService_1.channelDataService.deleteChannel(id);
                ChannelManager_1.channelManager.reloadChannel(id);
            },
            afterSave: (id) => ChannelManager_1.channelManager.reloadChannel(id),
            createDefaults: () => Config_1.config.getChannelDefaults(),
            createReturn: (id, body) => ({ id, ...body }),
            getSettings,
        });
        app.get('/api/profiles', (0, utils_1.api)(async () => {
            const rows = await Database_1.database.findAll(Database_1.database.channelSession, {
                where: { channelId: shared_1.WEB_CHANNEL_ID },
                order: [['createdAt', 'DESC']],
            });
            const channel = Config_1.config.getChannel(shared_1.WEB_CHANNEL_ID);
            const result = [];
            const seenProfileIds = new Set();
            for (const r of rows) {
                if (seenProfileIds.has(r.profileId))
                    continue;
                seenProfileIds.add(r.profileId);
                const profile = await ChannelDataService_1.channelDataService.getProfile(r.profileId);
                result.push({
                    id: String(r.profileId),
                    profileId: String(r.profileId),
                    name: r.sessionName || r.autoSessionName,
                    createdAt: r.createdAt,
                    agent: profile?.agentId ?? channel?.agent ?? '',
                    saver: profile?.saver ?? channel?.saver ?? '',
                    agentOverride: profile?.agentId ?? null,
                    saverOverride: profile?.saver ?? null,
                    workPath: profile?.workPath || undefined,
                    autoApproveAllTools: profile?.autoApproveAllTools || undefined,
                    disableWorkspaceContext: profile?.disableWorkspaceContext ?? undefined,
                    disableWorkspaceSkills: profile?.disableWorkspaceSkills ?? undefined,
                    disableWorkspaceMcp: profile?.disableWorkspaceMcp ?? undefined,
                    memory: profile?.memory ?? channel?.memory ?? null,
                    agenda: profile?.agenda ?? channel?.agenda ?? null,
                });
            }
            return result;
        }));
        app.post('/api/settings/profiles', (0, utils_1.api)(async (req) => {
            const sid = (0, crypto_1.randomUUID)();
            const { profile } = await ChannelDataService_1.channelDataService.createWebSession(shared_1.WEB_CHANNEL_ID, sid, req.body);
            return { id: String(profile.id), profileId: String(profile.id) };
        }));
        app.put('/api/settings/profiles/:id', (0, utils_1.api)(async (req) => {
            const id = req.params.id;
            const existing = await ChannelDataService_1.channelDataService.getWebSessionByProfileId(id, shared_1.WEB_CHANNEL_ID);
            if (!existing)
                (0, utils_1.throwBad)(`Session "${id}" not found`);
            const { profileId } = await ChannelDataService_1.channelDataService.updateWebSession(existing, req.body);
            return { id: String(profileId), profileId: String(profileId) };
        }));
        app.delete('/api/settings/profiles/:id', (0, utils_1.api)(async (req) => {
            const id = req.params.id;
            const existing = await ChannelDataService_1.channelDataService.getWebSessionByProfileId(id, shared_1.WEB_CHANNEL_ID);
            if (!existing)
                return { success: true };
            await ChannelDataService_1.channelDataService.deleteSession(existing.id);
            return { success: true };
        }));
    }
}
exports.SettingsRoutes = SettingsRoutes;
exports.settingsRoutes = new SettingsRoutes();
