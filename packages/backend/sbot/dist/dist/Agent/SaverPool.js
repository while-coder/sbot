"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SaverPool = void 0;
const scorpio_saver_1 = require("scorpio.saver");
const Config_1 = require("../Core/Config");
const LoggerService_1 = require("../Core/LoggerService");
const ChannelDataService_1 = require("../Session/ChannelDataService");
const logger = LoggerService_1.LoggerService.getLogger('SaverPool');
// 同一 Provider 存储位置只持有一个实例，避免多句柄并发访问同一文件/DB；
// 引用计数归零时立即 dispose。非 pooled Provider 每次 acquire 都新建。
class SaverPool {
    static inst;
    pool = new Map();
    static getInstance() {
        if (!SaverPool.inst)
            SaverPool.inst = new SaverPool();
        return SaverPool.inst;
    }
    async acquire(saverId, threadId) {
        const saverConfig = Config_1.config.getSaver(saverId);
        if (saverConfig === undefined) {
            throw new Error(`Saver "${saverId}" not configured`);
        }
        const provider = scorpio_saver_1.saverProviderRegistry.get(saverConfig.type);
        if (!provider) {
            throw new Error(`Saver provider is not registered: ${saverConfig.type}`);
        }
        const storagePath = provider.fileExtension
            ? Config_1.config.getSaverDBPath(saverId, threadId, provider.fileExtension)
            : undefined;
        const context = {
            saverId,
            threadId,
            storagePath,
            config: saverConfig.config ?? {},
            loggerService: { getLogger: name => LoggerService_1.LoggerService.getLogger(name) },
        };
        if (!provider.pooled) {
            const instance = await provider.create(context);
            return {
                saver: instance,
                release: () => instance.dispose(),
            };
        }
        const poolKey = provider.getPoolKey?.(context)
            ?? storagePath
            ?? `${saverConfig.type}:${saverId}:${threadId}`;
        const existing = this.pool.get(poolKey);
        if (existing) {
            existing.refCount++;
            return this.makeHandle(existing);
        }
        const instance = await provider.create(context);
        const entry = { instance, refCount: 1, poolKey };
        this.pool.set(poolKey, entry);
        return this.makeHandle(entry);
    }
    async acquireByDBSessionId(dbSessionId) {
        const session = await ChannelDataService_1.channelDataService.getSession(dbSessionId, true);
        if (!session)
            throw new Error(`ChannelSession not found: ${dbSessionId}`);
        const profile = await ChannelDataService_1.channelDataService.getProfile(session.profileId);
        const saverId = profile?.saver || Config_1.config.getChannel(session.channelId)?.saver;
        if (!saverId)
            throw new Error(`Session id=${session.id} has no saver configured`);
        const threadId = profile ? String(profile.id) : session.sessionId;
        return this.acquire(saverId, threadId);
    }
    makeHandle(entry) {
        let released = false;
        return {
            saver: entry.instance,
            release: async () => {
                if (released)
                    return;
                released = true;
                entry.refCount--;
                if (entry.refCount <= 0) {
                    this.pool.delete(entry.poolKey);
                    await entry.instance.dispose().catch(e => {
                        logger.warn(`Failed to dispose saver ${entry.poolKey}: ${e?.message ?? e}`);
                    });
                }
            },
        };
    }
    async disposeAll() {
        const entries = [...this.pool.values()];
        this.pool.clear();
        await Promise.allSettled(entries.map(e => e.instance.dispose()));
        if (entries.length)
            logger.info(`Disposed ${entries.length} pooled saver(s)`);
    }
}
exports.SaverPool = SaverPool;
