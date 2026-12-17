"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.systemRoutes = exports.SystemRoutes = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const sequelize_1 = require("sequelize");
const Config_1 = require("../../Core/Config");
const LoggerService_1 = require("../../Core/LoggerService");
const GlobalSkillService_1 = require("../../Agent/GlobalSkillService");
const GlobalAgentToolService_1 = require("../../Agent/GlobalAgentToolService");
const Database_1 = require("../../Core/Database");
const ChannelDataService_1 = require("../../Session/ChannelDataService");
const utils_1 = require("../../utils");
const ProcessLog_1 = require("../../Cli/ProcessLog");
const logger = LoggerService_1.LoggerService.getLogger('HttpServer.ts');
// 解析 usage 查询的时间参数：纯数字当毫秒时间戳，否则当 ISO 字符串；解析失败回退默认值。
function parseUsageTime(v, def) {
    if (!v)
        return def;
    const s = String(v);
    const n = Number(s);
    return Number.isFinite(n) && /^\d+$/.test(s) ? n : new Date(s).getTime() || def;
}
function applyUsageFilters(where, query) {
    for (const key of ['agentId', 'modelId', 'provider', 'channelId']) {
        const value = query[key];
        if (typeof value === 'string' && value)
            where[key] = value;
    }
}
function createUsageAggregate() {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, calls: 0 };
}
function accrueUsage(target, row) {
    target.inputTokens += row.inputTokens;
    target.outputTokens += row.outputTokens;
    target.totalTokens += row.totalTokens;
    target.cacheCreationTokens += row.cacheCreationTokens;
    target.cacheReadTokens += row.cacheReadTokens;
    target.calls += 1;
}
function readBundledMarkdown(name) {
    const candidates = [
        // Compiled package layout: dist/dist/Server/routes -> dist/
        path_1.default.resolve(__dirname, '../../../', name),
        // Source/dev layout when run directly from the monorepo.
        path_1.default.resolve(__dirname, '../../../../../', name),
        path_1.default.resolve(process.cwd(), name),
    ];
    for (const file of candidates) {
        try {
            if (fs_1.default.existsSync(file))
                return fs_1.default.readFileSync(file, 'utf8');
        }
        catch {
            // Optional About-page content; ignore unreadable candidates.
        }
    }
    return '';
}
class SystemRoutes {
    register(app, ctx) {
        app.get('/api/about', (0, utils_1.api)(req => {
            const data = {
                version: Config_1.config.pkg.version,
                name: Config_1.config.pkg.name,
                description: Config_1.config.pkg.description,
                releasenoteEn: Config_1.config.pkg.releasenoteEn || '',
                releasenoteZh: Config_1.config.pkg.releasenoteZh || '',
            };
            if (req.query.readme !== '1')
                return data;
            const readmeEn = readBundledMarkdown('README.md');
            const readmeZh = readBundledMarkdown('README.zh.md') || readmeEn;
            return { ...data, readmeEn, readmeZh };
        }));
        app.post('/api/reload', (0, utils_1.api)(() => {
            Config_1.config.reloadSettings();
            (0, GlobalSkillService_1.refreshGlobalSkillService)();
            (0, GlobalAgentToolService_1.refreshGlobalAgentToolService)();
            // 缓存里的 MemoryService 不强制丢弃 —— pool 不开放外部 invalidate（同 id 双实例会破坏 store）。
            // 已 acquire 的实例继续吃旧配置，refCount 归零自然 evict，下次 acquire 才拿到 reload 后的配置。
            return { message: 'Config reloaded' };
        }));
        app.post('/api/shutdown', (0, utils_1.api)(async (req) => {
            (0, ProcessLog_1.setProcessExitReason)(req.get('X-Sbot-Shutdown-Source') === 'cli' ? 'cli_stop' : 'api_shutdown', true);
            logger.info('Shutdown requested via API');
            // 进入排空状态后拒绝新任务；现有 Agent / memory / agenda 工作完成后再退出。
            void ctx.shutdown();
            return { message: 'Shutdown initiated; waiting for active work to finish...' };
        }));
        // 清理跨表引用孤儿数据。默认 dryRun：只返回报告不删，?apply=1 才真正清。
        app.post('/api/admin/cleanup-orphans', (0, utils_1.api)(async (req) => {
            const apply = req.query.apply === '1' || req.body?.apply === true;
            return ChannelDataService_1.channelDataService.cleanupOrphans({ dryRun: !apply });
        }));
        // Token 用量总览：一次返回汇总、趋势、维度明细和筛选项。
        app.get('/api/usage-overview', (0, utils_1.api)(async (req) => {
            const now = Date.now();
            const endMs = parseUsageTime(req.query.end, now);
            const startMs = parseUsageTime(req.query.start, now - 30 * 24 * 3600_000);
            const granularity = req.query.granularity === 'hourly' ? 'hourly' : 'daily';
            const where = { timestamp: { [sequelize_1.Op.gte]: startMs, [sequelize_1.Op.lt]: endMs } };
            applyUsageFilters(where, req.query);
            const rows = await Database_1.database.findAll(Database_1.database.usageLogs, {
                where,
                order: [['timestamp', 'ASC']],
            });
            const summary = createUsageAggregate();
            const trend = new Map();
            const model = new Map();
            const agent = new Map();
            const provider = new Map();
            const channel = new Map();
            const accrueBreakdown = (map, key, label, row) => {
                let item = map.get(key);
                if (!item) {
                    item = { key, label, ...createUsageAggregate() };
                    map.set(key, item);
                }
                if (label)
                    item.label = label;
                accrueUsage(item, row);
            };
            for (const row of rows) {
                accrueUsage(summary, row);
                accrueBreakdown(model, row.modelId, row.modelName, row);
                accrueBreakdown(agent, row.agentId, row.agentName, row);
                accrueBreakdown(provider, row.provider, row.provider, row);
                accrueBreakdown(channel, row.channelId, Config_1.config.getChannel(row.channelId)?.name || '', row);
                const date = new Date(Number(row.timestamp));
                const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
                const hour = `${day}T${String(date.getHours()).padStart(2, '0')}`;
                const key = granularity === 'hourly' ? hour : day;
                let bucket = trend.get(key);
                if (!bucket) {
                    const bucketStart = granularity === 'hourly'
                        ? new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()).getTime()
                        : new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
                    const bucketEnd = granularity === 'hourly'
                        ? bucketStart + 3600_000
                        : new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
                    bucket = {
                        ...(granularity === 'hourly' ? { hour } : { date: day }),
                        startMs: bucketStart,
                        endMs: bucketEnd,
                        ...createUsageAggregate(),
                    };
                    trend.set(key, bucket);
                }
                accrueUsage(bucket, row);
            }
            // 筛选项只受时间范围影响，避免选择某项后其他候选项消失。
            const optionRows = await Database_1.database.findAll(Database_1.database.usageLogs, {
                where: { timestamp: { [sequelize_1.Op.gte]: startMs, [sequelize_1.Op.lt]: endMs } },
                attributes: ['agentId', 'agentName', 'modelId', 'modelName', 'provider', 'channelId'],
                group: ['agentId', 'agentName', 'modelId', 'modelName', 'provider', 'channelId'],
            });
            const agents = new Map();
            const models = new Map();
            const providers = new Set();
            const channels = new Set();
            for (const row of optionRows) {
                if (row.agentId)
                    agents.set(row.agentId, row.agentName || row.agentId);
                if (row.modelId)
                    models.set(row.modelId, row.modelName || row.modelId);
                if (row.provider)
                    providers.add(row.provider);
                if (row.channelId)
                    channels.add(row.channelId);
            }
            const byLabel = (a, b) => a.label.localeCompare(b.label);
            const sortDesc = (map) => Array.from(map.values()).sort((a, b) => b.totalTokens - a.totalTokens);
            return {
                summary,
                trend: Array.from(trend.values()).sort((a, b) => a.startMs - b.startMs),
                byModel: sortDesc(model),
                byAgent: sortDesc(agent),
                byProvider: sortDesc(provider),
                byChannel: sortDesc(channel),
                filterOptions: {
                    agents: Array.from(agents, ([id, label]) => ({ id, label })).sort(byLabel),
                    models: Array.from(models, ([id, label]) => ({ id, label })).sort(byLabel),
                    providers: Array.from(providers).sort(),
                    channels: Array.from(channels, id => ({ id, label: Config_1.config.getChannel(id)?.name || '' })).sort(byLabel),
                },
            };
        }));
        // 调用明细分页，按时间倒序。
        app.get('/api/usage-logs', (0, utils_1.api)(async (req) => {
            const now = Date.now();
            const endMs = parseUsageTime(req.query.end, now);
            const startMs = parseUsageTime(req.query.start, now - 7 * 24 * 3600_000);
            const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
            const offset = Math.max(Number(req.query.offset) || 0, 0);
            const where = { timestamp: { [sequelize_1.Op.gte]: startMs, [sequelize_1.Op.lt]: endMs } };
            applyUsageFilters(where, req.query);
            const total = await Database_1.database.count(Database_1.database.usageLogs, { where });
            const rows = await Database_1.database.findAll(Database_1.database.usageLogs, {
                where,
                order: [['timestamp', 'DESC']],
                limit,
                offset,
            });
            return { rows, total };
        }));
        // 按 threadId/profileId 查询 token 用量。
        app.get('/api/thread-usage', (0, utils_1.api)(async (req) => {
            const threads = (req.query.threads || '').split(',').filter(Boolean);
            const sessions = (req.query.sessions || '').split(',').filter(Boolean);
            const result = {};
            if (threads.length > 0)
                Object.assign(result, await Database_1.database.loadThreadUsages(threads));
            for (const sid of sessions) {
                const profileId = Number(sid);
                const profile = Number.isInteger(profileId) && profileId > 0 ? await ChannelDataService_1.channelDataService.getProfile(profileId) : null;
                if (profile)
                    result[sid] = { inputTokens: profile.inputTokens, outputTokens: profile.outputTokens, totalTokens: profile.totalTokens, lastInputTokens: profile.lastInputTokens, lastOutputTokens: profile.lastOutputTokens, lastTotalTokens: profile.lastTotalTokens };
            }
            return result;
        }));
    }
}
exports.SystemRoutes = SystemRoutes;
exports.systemRoutes = new SystemRoutes();
