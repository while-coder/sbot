"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.HistoryCommand = exports.VersionCommand = exports.TokensCommand = exports.AutoApproveCommand = exports.AgendaCommand = exports.MemoryCommand = exports.SaverCommand = exports.AgentCommand = exports.WorkpathCommand = exports.StatusCommand = exports.CompactCommand = exports.ClearCommand = exports.LogCommand = void 0;
exports.getBuiltInCommands = getBuiltInCommands;
const path_1 = __importDefault(require("path"));
const promises_1 = __importDefault(require("fs/promises"));
const scorpio_ai_1 = require("scorpio.ai");
const ChannelDataService_1 = require("./ChannelDataService");
const Database_1 = require("../Core/Database");
const SaverPool_1 = require("../Agent/SaverPool");
const Config_1 = require("../Core/Config");
const PromptLoader_1 = require("../Core/PromptLoader");
const PendingAsk_1 = require("../Processing/PendingAsk");
const BUILTIN_ARG_LIST = 'list';
const BUILTIN_ARG_RESET = 'reset';
const BUILTIN_ARG_CLEAR = 'clear';
function mdText(value) {
    return String(value).replace(/[\\`*_{}[\]()#+\-.!|>]/g, '\\$&');
}
function mdCode(value) {
    const text = String(value);
    const runs = text.match(/`+/g) ?? [];
    const fence = '`'.repeat(Math.max(1, ...runs.map(run => run.length + 1)));
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
}
function mdCodeBlock(content, language = 'text') {
    const runs = content.match(/`{3,}/g) ?? [];
    const fence = '`'.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
    return `${fence}${language}\n${content}\n${fence}`;
}
function mdMaybeCode(value, emptyText) {
    return value ? mdCode(value) : emptyText;
}
function mdTitle(title, summary) {
    return summary ? `**${title}**：${summary}` : `**${title}**`;
}
function mdItem(label, value) {
    return `- ${label}：${value}`;
}
function mdNamedRef(id, name) {
    return `${mdCode(id)}${name ? `（${mdText(name)}）` : ''}`;
}
function mdEnabled(value) {
    return value ? '启用' : '停用';
}
function mdModelName(id) {
    if (!id)
        return '(未配置)';
    const model = Config_1.config.settings.models?.[id];
    if (!model)
        return `${mdCode(id)}（模型配置不存在）`;
    return mdText(model.name || model.model || id);
}
function mdConfiguredRef(id, name) {
    return name ? mdNamedRef(id, name) : `${mdCode(id)}（配置不存在）`;
}
function mdOptionalRef(id, name, exists, suffix = '') {
    if (!id)
        return '(未设置)';
    return exists ? `${mdNamedRef(id, name)}${suffix}` : `${mdCode(id)}（配置不存在）`;
}
function mdChannelDefaultUsage(profileValue, channelValue) {
    if (profileValue != null)
        return '否（当前 Profile）';
    return channelValue ? '是' : '是（渠道未配置）';
}
function mdWithChannelDefaultUsage(value, profileValue, channelValue) {
    return `${value} · 使用渠道默认：${mdChannelDefaultUsage(profileValue, channelValue)}`;
}
/** 解析当前会话的有效配置；拿不到上下文时返回 null */
async function resolveEff(ctx) {
    const session = ctx.context;
    if (ctx.args?.dbSessionId == null)
        return null;
    return (await session.resolveSessionConfig(ctx.args)) ?? null;
}
/** profile 被多个会话共享时的提示文案（仅当 >1 时返回，否则空串） */
async function shareHint(profileId) {
    const count = await Database_1.database.count(Database_1.database.channelSession, { where: { profileId } });
    if (count <= 1)
        return '';
    return `\n\n> ⚠️ 此配置被 ${count} 个会话共享，改动对它们全部生效。`;
}
/** 把布尔开关参数解析成 true/false/undefined（undefined = 仅查询） */
function parseToggle(value) {
    if (value == null)
        return undefined;
    const lower = value.toLowerCase();
    if (['on', 'true', '1', 'yes', 'open', '开'].includes(lower))
        return true;
    if (['off', 'false', '0', 'no', 'close', '关'].includes(lower))
        return false;
    return undefined;
}
let LogCommand = class LogCommand {
    _context;
    lines;
    level;
    date;
    async execute() {
        const logsDir = Config_1.config.getConfigPath("logs");
        const dateStr = this.date ?? new Date().toISOString().slice(0, 10);
        const logFile = path_1.default.join(logsDir, `log.${dateStr}.log`);
        try {
            const content = await promises_1.default.readFile(logFile, 'utf-8');
            let lines = content.split('\n').filter(Boolean);
            if (this.level) {
                const levelUpper = this.level.toUpperCase();
                lines = lines.filter(line => line.includes(`[${levelUpper}]`));
            }
            const total = lines.length;
            lines = lines.slice(-this.lines);
            if (lines.length === 0)
                return `${mdTitle('日志')}\n没有找到匹配的日志记录。`;
            return [
                mdTitle('日志', `${mdCode(dateStr)}，共 ${total} 条，显示最近 ${lines.length} 条`),
                '',
                mdCodeBlock(lines.join('\n'), 'log'),
            ].join('\n');
        }
        catch (e) {
            if (e.code === 'ENOENT')
                return mdTitle('日志文件不存在', mdCode(`log.${dateStr}.log`));
            return mdTitle('读取日志失败', mdText(e.message));
        }
    }
};
exports.LogCommand = LogCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('lines', {
        description: '显示的日志行数',
        required: false,
        parser: scorpio_ai_1.Parsers.int,
        default: '50'
    }),
    __metadata("design:type", Number)
], LogCommand.prototype, "lines", void 0);
__decorate([
    (0, scorpio_ai_1.Option)(['-l', '--level <level>'], {
        description: '过滤日志级别 (debug/info/warn/error)',
        parser: scorpio_ai_1.Parsers.enum(['debug', 'info', 'warn', 'error']),
    }),
    __metadata("design:type", String)
], LogCommand.prototype, "level", void 0);
__decorate([
    (0, scorpio_ai_1.Option)(['-d', '--date <date>'], {
        description: '指定日期 (yyyy-MM-dd)',
    }),
    __metadata("design:type", String)
], LogCommand.prototype, "date", void 0);
exports.LogCommand = LogCommand = __decorate([
    (0, scorpio_ai_1.Command)('log', '查看系统日志')
], LogCommand);
/**
 * /clear 命令 - 清理当前会话的 saver 历史记录
 */
let ClearCommand = class ClearCommand {
    _context;
    async execute() {
        const session = this._context.context;
        const dbSessionId = this._context.args?.dbSessionId;
        if (dbSessionId == null)
            return mdTitle('无法识别当前会话上下文');
        let handle;
        try {
            handle = await SaverPool_1.SaverPool.getInstance().acquireByDBSessionId(dbSessionId);
        }
        catch (e) {
            return mdTitle('无法获取 saver', mdText((0, scorpio_ai_1.formatError)(e)));
        }
        try {
            const ask = await (0, PendingAsk_1.loadPendingAsk)(handle.saver);
            await handle.saver.clearMessages();
            if (ask)
                await session.dismissPendingAsk(ask, this._context.args);
            session.settings = {};
            session.saveSettings();
            return mdTitle('历史记录已清理');
        }
        finally {
            await handle.release();
        }
    }
};
exports.ClearCommand = ClearCommand;
exports.ClearCommand = ClearCommand = __decorate([
    (0, scorpio_ai_1.Command)('clear', '清理当前会话的历史记录')
], ClearCommand);
/**
 * /compact 命令 - 手动压缩对话历史
 */
let CompactCommand = class CompactCommand {
    _context;
    async execute() {
        const session = this._context.context;
        const dbSessionId = this._context.args?.dbSessionId;
        if (dbSessionId == null)
            return mdTitle('无法识别当前会话上下文');
        const eff = await session.resolveSessionConfig(this._context.args);
        const agentId = eff?.resolved.agentId;
        if (!agentId)
            return mdTitle('无法识别当前 Agent 配置');
        const agentEntry = Config_1.config.getAgent(agentId);
        if (!agentEntry)
            return mdTitle('Agent 配置不存在', mdCode(agentId));
        if (agentEntry.type !== Config_1.AgentMode.Single && agentEntry.type !== Config_1.AgentMode.ReAct)
            return mdTitle('当前 Agent 类型不支持压缩');
        const toolEntry = agentEntry;
        const compactModelId = toolEntry.compactModel || toolEntry.model;
        const summaryModel = Config_1.config.getModelService(compactModelId);
        if (!summaryModel)
            return mdTitle('模型不可用', mdCode(compactModelId));
        let handle;
        try {
            handle = await SaverPool_1.SaverPool.getInstance().acquireByDBSessionId(dbSessionId);
        }
        catch (e) {
            return mdTitle('无法获取 saver', mdText((0, scorpio_ai_1.formatError)(e)));
        }
        try {
            const compactor = new scorpio_ai_1.ConversationCompactor(summaryModel, (0, PromptLoader_1.loadPrompt)('compact/instruction.txt'), (0, PromptLoader_1.loadPrompt)('compact/post_message.txt'), (0, PromptLoader_1.loadPrompt)('compact/post_continuation.txt'), scorpio_ai_1.GlobalLoggerService.getLoggerService());
            const allMessages = await handle.saver.getAllMessages();
            if ((0, PendingAsk_1.readPendingAsk)(allMessages.map(row => row.message)))
                return mdTitle('请先处理当前待回答的问题');
            if (allMessages.length <= 1)
                return `${mdTitle('无需压缩')}\n消息过少。`;
            const postMessage = await compactor.compact(allMessages, false);
            const compactedIds = allMessages.map(m => m.id);
            await handle.saver.applyCompaction(compactedIds, postMessage);
            return mdTitle('压缩完成', `已压缩 ${allMessages.length} 条消息`);
        }
        finally {
            await handle.release();
        }
    }
};
exports.CompactCommand = CompactCommand;
exports.CompactCommand = CompactCommand = __decorate([
    (0, scorpio_ai_1.Command)('compact', '压缩当前会话的对话历史')
], CompactCommand);
/**
 * /status 命令 - 查看当前会话的有效配置概览（只读）
 */
let StatusCommand = class StatusCommand {
    _context;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        const channel = Config_1.config.getChannel(eff.session.channelId);
        const lines = [];
        let agentLine = '(未设置)';
        let modelLine = '';
        if (resolved.agentId) {
            try {
                const agent = Config_1.config.getAgent(resolved.agentId);
                agentLine = `${mdNamedRef(agent.id, agent.name)} · ${mdCode(agent.type)}`;
                const modelId = agent.model;
                if (modelId) {
                    const model = Config_1.config.settings.models?.[modelId];
                    modelLine = mdNamedRef(modelId, model?.name || model?.model);
                }
            }
            catch {
                agentLine = `${mdCode(resolved.agentId)}（配置不存在）`;
            }
        }
        const saver = resolved.saver ? Config_1.config.getSaver(resolved.saver) : undefined;
        const memory = resolved.memory ? Config_1.config.getMemoryProfile(resolved.memory) : undefined;
        const agenda = resolved.agenda ? Config_1.config.getAgendaProfile(resolved.agenda) : undefined;
        lines.push(mdTitle('当前会话'));
        lines.push(mdItem('Agent', mdWithChannelDefaultUsage(agentLine, profile.agentId, channel?.agent)));
        if (modelLine)
            lines.push(mdItem('模型', modelLine));
        lines.push(mdItem('Saver', mdWithChannelDefaultUsage(mdOptionalRef(resolved.saver, saver?.name, !!saver, saver ? ` · ${mdCode(saver.type)}` : ''), profile.saver, channel?.saver)));
        lines.push(mdItem('Memory Profile', mdWithChannelDefaultUsage(mdOptionalRef(resolved.memory, memory?.name, !!memory, memory ? ` · ${mdEnabled(memory.enabled)}` : ''), profile.memory, channel?.memory)));
        lines.push(mdItem('Agenda Profile', mdWithChannelDefaultUsage(mdOptionalRef(resolved.agenda, agenda?.name, !!agenda, agenda ? ` · ${mdEnabled(agenda.enabled)}` : ''), profile.agenda, channel?.agenda)));
        lines.push(mdItem('工作目录', mdMaybeCode(resolved.workPath, '(未设置)')));
        lines.push(mdItem('自动批准全部工具', resolved.autoApproveAllTools ? '开' : '关'));
        lines.push(mdItem('Token', `累计 ${profile.totalTokens}，上轮 ${profile.lastTotalTokens}`));
        return lines.join('\n');
    }
};
exports.StatusCommand = StatusCommand;
exports.StatusCommand = StatusCommand = __decorate([
    (0, scorpio_ai_1.Command)('status', '查看当前会话的有效配置概览')
], StatusCommand);
/**
 * /workpath 命令 - 查看 / 设置 / 重置工作目录
 */
let WorkpathCommand = class WorkpathCommand {
    _context;
    path;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        // 查看
        if (!this.path) {
            const cur = resolved.workPath || '(未设置，使用渠道默认或进程目录)';
            return mdTitle('当前工作目录', resolved.workPath ? mdCode(cur) : cur);
        }
        // 重置
        if (this.path === BUILTIN_ARG_RESET || this.path === BUILTIN_ARG_CLEAR) {
            await ChannelDataService_1.channelDataService.updateProfile(profile.id, { workPath: null });
            return `${mdTitle('工作目录已清空')}\n已回退渠道默认。${await shareHint(profile.id)}`;
        }
        // 设置：要求绝对路径且为已存在目录
        if (!path_1.default.isAbsolute(this.path)) {
            return mdTitle('路径必须是绝对路径', mdCode(this.path));
        }
        try {
            const stat = await promises_1.default.stat(this.path);
            if (!stat.isDirectory())
                return mdTitle('路径不是目录', mdCode(this.path));
        }
        catch {
            return mdTitle('目录不存在', mdCode(this.path));
        }
        await ChannelDataService_1.channelDataService.updateProfile(profile.id, { workPath: this.path });
        return `${mdTitle('工作目录已设置', mdCode(this.path))}${await shareHint(profile.id)}`;
    }
};
exports.WorkpathCommand = WorkpathCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('path', {
        description: `工作目录绝对路径；传 ${BUILTIN_ARG_RESET}/${BUILTIN_ARG_CLEAR} 清空回退渠道默认；不传则查看当前值`,
        required: false,
    }),
    __metadata("design:type", String)
], WorkpathCommand.prototype, "path", void 0);
exports.WorkpathCommand = WorkpathCommand = __decorate([
    (0, scorpio_ai_1.Command)('workpath', '查看或设置当前会话的工作目录')
], WorkpathCommand);
/**
 * /agent 命令 - 查看 / 列出 / 切换 Agent
 */
let AgentCommand = class AgentCommand {
    _context;
    id;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        // 列出
        if (this.id === BUILTIN_ARG_LIST) {
            const agents = Config_1.config.listAgents();
            if (agents.length === 0)
                return mdTitle('没有可用的 Agent');
            return `${mdTitle('可用 Agent')}\n` + agents
                .map(a => {
                const tags = a.tags?.length ? ` ${a.tags.map(tag => mdCode(`#${tag}`)).join(' ')}` : '';
                return `- ${mdNamedRef(a.id, a.name)} · ${mdCode(a.type)}${tags}`;
            })
                .join('\n');
        }
        // 查看
        if (!this.id) {
            const cur = resolved.agentId || '(未设置)';
            const channel = Config_1.config.getChannel(eff.session.channelId);
            return [
                mdTitle('当前 Agent'),
                mdItem('生效值', resolved.agentId ? mdCode(cur) : cur),
                mdItem('使用渠道默认', mdChannelDefaultUsage(profile.agentId, channel?.agent)),
                '',
                `使用 ${mdCode(`/agent ${BUILTIN_ARG_LIST}`)} 查看全部，${mdCode('/agent <id>')} 切换。`,
            ].join('\n');
        }
        // 重置
        if (this.id === BUILTIN_ARG_RESET) {
            const channel = Config_1.config.getChannel(eff.session.channelId);
            await ChannelDataService_1.channelDataService.updateProfile(profile.id, { agentId: null });
            return `${mdTitle('Agent 设置已清空')}\n${mdItem('使用渠道默认', mdChannelDefaultUsage(null, channel?.agent))}${await shareHint(profile.id)}`;
        }
        // 切换
        if (!Config_1.config.agentExists(this.id)) {
            return `${mdTitle('Agent 不存在', mdCode(this.id))}\n使用 ${mdCode(`/agent ${BUILTIN_ARG_LIST}`)} 查看可用项。`;
        }
        await ChannelDataService_1.channelDataService.updateProfile(profile.id, { agentId: this.id });
        return `${mdTitle('Agent 已切换', mdCode(this.id))}\n${mdItem('使用渠道默认', '否（当前 Profile）')}${await shareHint(profile.id)}`;
    }
};
exports.AgentCommand = AgentCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('id', {
        description: `Agent ID；传 ${BUILTIN_ARG_LIST} 列出全部；传 ${BUILTIN_ARG_RESET} 回退渠道默认；不传则查看当前`,
        required: false,
    }),
    __metadata("design:type", String)
], AgentCommand.prototype, "id", void 0);
exports.AgentCommand = AgentCommand = __decorate([
    (0, scorpio_ai_1.Command)('agent', '查看、列出或切换当前会话的 Agent')
], AgentCommand);
/**
 * /saver 命令 - 查看 / 列出 / 切换 Saver
 */
let SaverCommand = class SaverCommand {
    _context;
    id;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        // 列出
        if (this.id === BUILTIN_ARG_LIST) {
            const savers = Object.entries(Config_1.config.settings.savers ?? {})
                .sort(([a], [b]) => a.localeCompare(b));
            if (savers.length === 0)
                return mdTitle('没有可用的 Saver');
            return `${mdTitle('可用 Saver')}\n` + savers
                .map(([id, saver]) => `- ${mdNamedRef(id, saver.name)} · ${mdCode(saver.type)}`)
                .join('\n');
        }
        // 查看
        if (!this.id) {
            const cur = resolved.saver || '(未设置)';
            const channel = Config_1.config.getChannel(eff.session.channelId);
            return [
                mdTitle('当前 Saver'),
                mdItem('生效值', resolved.saver ? mdCode(cur) : cur),
                mdItem('使用渠道默认', mdChannelDefaultUsage(profile.saver, channel?.saver)),
                '',
                `使用 ${mdCode(`/saver ${BUILTIN_ARG_LIST}`)} 查看全部，${mdCode('/saver <id>')} 切换。`,
            ].join('\n');
        }
        // 重置
        if (this.id === BUILTIN_ARG_RESET) {
            const channel = Config_1.config.getChannel(eff.session.channelId);
            await ChannelDataService_1.channelDataService.updateProfile(profile.id, { saver: null });
            return `${mdTitle('Saver 设置已清空')}\n${mdItem('使用渠道默认', mdChannelDefaultUsage(null, channel?.saver))}${await shareHint(profile.id)}`;
        }
        // 切换
        if (!Config_1.config.getSaver(this.id)) {
            return `${mdTitle('Saver 不存在', mdCode(this.id))}\n使用 ${mdCode(`/saver ${BUILTIN_ARG_LIST}`)} 查看可用项。`;
        }
        await ChannelDataService_1.channelDataService.updateProfile(profile.id, { saver: this.id });
        return `${mdTitle('Saver 已切换', mdCode(this.id))}\n${mdItem('使用渠道默认', '否（当前 Profile）')}${await shareHint(profile.id)}`;
    }
};
exports.SaverCommand = SaverCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('id', {
        description: `Saver ID；传 ${BUILTIN_ARG_LIST} 列出全部；传 ${BUILTIN_ARG_RESET} 回退渠道默认；不传则查看当前`,
        required: false,
    }),
    __metadata("design:type", String)
], SaverCommand.prototype, "id", void 0);
exports.SaverCommand = SaverCommand = __decorate([
    (0, scorpio_ai_1.Command)('saver', '查看、列出或切换当前会话的 Saver')
], SaverCommand);
/**
 * /memory 命令 - 查看 / 列出 / 切换 Memory Profile
 */
let MemoryCommand = class MemoryCommand {
    _context;
    id;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        // 列出
        if (this.id === BUILTIN_ARG_LIST) {
            const profiles = Object.entries(Config_1.config.settings.memoryProfiles ?? {})
                .sort(([a], [b]) => a.localeCompare(b));
            if (profiles.length === 0)
                return mdTitle('没有可用的 Memory Profile');
            return `${mdTitle('可用 Memory Profile')}\n` + profiles
                .map(([id, p]) => `- ${mdNamedRef(id, p.name)} · ${mdEnabled(p.enabled)} · 模型 ${mdModelName(p.writerModel)}`)
                .join('\n');
        }
        // 查看
        if (!this.id) {
            const cur = resolved.memory || '(未设置)';
            const p = resolved.memory ? Config_1.config.getMemoryProfile(resolved.memory) : undefined;
            const channel = Config_1.config.getChannel(eff.session.channelId);
            const current = resolved.memory
                ? `${mdNamedRef(resolved.memory, p?.name)}${p ? ` · ${mdEnabled(p.enabled)} · 模型 ${mdModelName(p.writerModel)}` : '（配置不存在）'}`
                : cur;
            return [
                mdTitle('当前 Memory Profile'),
                mdItem('生效值', current),
                mdItem('使用渠道默认', mdChannelDefaultUsage(profile.memory, channel?.memory)),
                '',
                `使用 ${mdCode(`/memory ${BUILTIN_ARG_LIST}`)} 查看全部，${mdCode('/memory <id>')} 切换。`,
            ].join('\n');
        }
        // 重置
        if (this.id === BUILTIN_ARG_RESET) {
            const channel = Config_1.config.getChannel(eff.session.channelId);
            await ChannelDataService_1.channelDataService.updateProfile(profile.id, { memory: null });
            return `${mdTitle('Memory Profile 设置已清空')}\n${mdItem('使用渠道默认', mdChannelDefaultUsage(null, channel?.memory))}${await shareHint(profile.id)}`;
        }
        // 切换
        if (!Config_1.config.getMemoryProfile(this.id)) {
            return `${mdTitle('Memory Profile 不存在', mdCode(this.id))}\n使用 ${mdCode(`/memory ${BUILTIN_ARG_LIST}`)} 查看可用项。`;
        }
        await ChannelDataService_1.channelDataService.updateProfile(profile.id, { memory: this.id });
        return `${mdTitle('Memory Profile 已切换', mdCode(this.id))}\n${mdItem('使用渠道默认', '否（当前 Profile）')}${await shareHint(profile.id)}`;
    }
};
exports.MemoryCommand = MemoryCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('id', {
        description: `Memory Profile ID；传 ${BUILTIN_ARG_LIST} 列出全部；传 ${BUILTIN_ARG_RESET} 回退渠道默认；不传则查看当前`,
        required: false,
    }),
    __metadata("design:type", String)
], MemoryCommand.prototype, "id", void 0);
exports.MemoryCommand = MemoryCommand = __decorate([
    (0, scorpio_ai_1.Command)('memory', '查看、列出或切换当前会话的 Memory Profile')
], MemoryCommand);
/**
 * /agenda 命令 - 查看 / 列出 / 切换 Agenda Profile
 */
let AgendaCommand = class AgendaCommand {
    _context;
    id;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        // 列出
        if (this.id === BUILTIN_ARG_LIST) {
            const profiles = Object.entries(Config_1.config.settings.agendaProfiles ?? {})
                .sort(([a], [b]) => a.localeCompare(b));
            if (profiles.length === 0)
                return mdTitle('没有可用的 Agenda Profile');
            return `${mdTitle('可用 Agenda Profile')}\n` + profiles
                .map(([id, p]) => {
                const sync = p.syncModel ? `sync ${mdModelName(p.syncModel)}` : 'sync 未配置';
                return `- ${mdNamedRef(id, p.name)} · ${mdEnabled(p.enabled)} · ${sync}`;
            })
                .join('\n');
        }
        // 查看
        if (!this.id) {
            const cur = resolved.agenda || '(未设置)';
            const p = resolved.agenda ? Config_1.config.getAgendaProfile(resolved.agenda) : undefined;
            const channel = Config_1.config.getChannel(eff.session.channelId);
            const current = resolved.agenda
                ? `${mdNamedRef(resolved.agenda, p?.name)}${p ? ` · ${mdEnabled(p.enabled)} · ${p.syncModel ? `sync ${mdModelName(p.syncModel)}` : 'sync 未配置'}` : '（配置不存在）'}`
                : cur;
            return [
                mdTitle('当前 Agenda Profile'),
                mdItem('生效值', current),
                mdItem('使用渠道默认', mdChannelDefaultUsage(profile.agenda, channel?.agenda)),
                '',
                `使用 ${mdCode(`/agenda ${BUILTIN_ARG_LIST}`)} 查看全部，${mdCode('/agenda <id>')} 切换。`,
            ].join('\n');
        }
        // 重置
        if (this.id === BUILTIN_ARG_RESET) {
            const channel = Config_1.config.getChannel(eff.session.channelId);
            await ChannelDataService_1.channelDataService.updateProfile(profile.id, { agenda: null });
            return `${mdTitle('Agenda Profile 设置已清空')}\n${mdItem('使用渠道默认', mdChannelDefaultUsage(null, channel?.agenda))}${await shareHint(profile.id)}`;
        }
        // 切换
        if (!Config_1.config.getAgendaProfile(this.id)) {
            return `${mdTitle('Agenda Profile 不存在', mdCode(this.id))}\n使用 ${mdCode(`/agenda ${BUILTIN_ARG_LIST}`)} 查看可用项。`;
        }
        await ChannelDataService_1.channelDataService.updateProfile(profile.id, { agenda: this.id });
        return `${mdTitle('Agenda Profile 已切换', mdCode(this.id))}\n${mdItem('使用渠道默认', '否（当前 Profile）')}${await shareHint(profile.id)}`;
    }
};
exports.AgendaCommand = AgendaCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('id', {
        description: `Agenda Profile ID；传 ${BUILTIN_ARG_LIST} 列出全部；传 ${BUILTIN_ARG_RESET} 回退渠道默认；不传则查看当前`,
        required: false,
    }),
    __metadata("design:type", String)
], AgendaCommand.prototype, "id", void 0);
exports.AgendaCommand = AgendaCommand = __decorate([
    (0, scorpio_ai_1.Command)('agenda', '查看、列出或切换当前会话的 Agenda Profile')
], AgendaCommand);
/**
 * /autoapprove 命令 - 查看 / 开关全量工具自动批准
 */
let AutoApproveCommand = class AutoApproveCommand {
    _context;
    value;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { resolved, profile } = eff;
        const toggle = parseToggle(this.value);
        // 查看
        if (toggle === undefined) {
            if (this.value != null)
                return `${mdTitle('无法识别的开关值', mdCode(this.value))}\n可用值：${mdCode('on')} / ${mdCode('off')}`;
            return mdTitle('自动批准全部工具', resolved.autoApproveAllTools ? '开' : '关');
        }
        await ChannelDataService_1.channelDataService.updateProfile(profile.id, { autoApproveAllTools: toggle });
        const note = toggle ? '\n\n> ⚠️ 已开启：所有工具调用将无需确认，请谨慎。' : '';
        return `${mdTitle('自动批准全部工具', toggle ? '开' : '关')}${note}${await shareHint(profile.id)}`;
    }
};
exports.AutoApproveCommand = AutoApproveCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('value', {
        description: 'on 开启 / off 关闭；不传则查看当前',
        required: false,
    }),
    __metadata("design:type", String)
], AutoApproveCommand.prototype, "value", void 0);
exports.AutoApproveCommand = AutoApproveCommand = __decorate([
    (0, scorpio_ai_1.Command)('autoapprove', '查看或开关「自动批准全部工具」')
], AutoApproveCommand);
/**
 * /tokens 命令 - 查看 token 使用量（只读）
 */
let TokensCommand = class TokensCommand {
    _context;
    async execute() {
        const eff = await resolveEff(this._context);
        if (!eff)
            return mdTitle('无法识别当前会话上下文');
        const { profile } = eff;
        return [
            mdTitle('Token 使用量'),
            mdItem('累计', `输入 ${profile.inputTokens} / 输出 ${profile.outputTokens} / 合计 ${profile.totalTokens}`),
            mdItem('上轮', `输入 ${profile.lastInputTokens} / 输出 ${profile.lastOutputTokens} / 合计 ${profile.lastTotalTokens}`),
        ].join('\n');
    }
};
exports.TokensCommand = TokensCommand;
exports.TokensCommand = TokensCommand = __decorate([
    (0, scorpio_ai_1.Command)('tokens', '查看当前会话的 token 使用量')
], TokensCommand);
/**
 * /version 命令 - 查看 sbot 版本（只读）
 */
let VersionCommand = class VersionCommand {
    _context;
    async execute() {
        const { name, version } = Config_1.config.pkg;
        return mdTitle(mdText(name), mdCode(`v${version}`));
    }
};
exports.VersionCommand = VersionCommand;
exports.VersionCommand = VersionCommand = __decorate([
    (0, scorpio_ai_1.Command)('version', '查看 sbot 版本')
], VersionCommand);
/** 把消息内容压缩成单行摘要（提取文本，图片/音频用占位符替代，截断） */
function summarizeContent(content, maxLen = 120) {
    let text;
    if (typeof content === 'string') {
        text = content;
    }
    else {
        text = content.map(part => {
            if (part.type === 'text')
                return part.text ?? '';
            if (part.type === 'image' || part.type === 'image_url')
                return '[图片]';
            if (part.type === 'audio')
                return '[音频]';
            return '';
        }).join(' ');
    }
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
}
/** 单条历史消息格式化成一行 */
function formatHistoryLine(stored) {
    const m = stored.message;
    switch (m.role) {
        case scorpio_ai_1.MessageRole.Human:
            return mdItem('用户', mdText(summarizeContent(m.content) || '(空)'));
        case scorpio_ai_1.MessageRole.AI: {
            if (m.tool_calls?.length) {
                return mdItem('AI', `调用工具 ${m.tool_calls.map(t => mdCode(t.name)).join('、')}`);
            }
            return mdItem('AI', mdText(summarizeContent(m.content) || '(空)'));
        }
        case scorpio_ai_1.MessageRole.Tool:
            return mdItem('工具', `${mdCode(m.name ?? '工具')}${m.status ? `（${mdText(m.status)}）` : ''}：${mdText(summarizeContent(m.content) || '(空)')}`);
        case scorpio_ai_1.MessageRole.System:
            return mdItem('System', mdText(summarizeContent(m.content) || '(空)'));
        default:
            return mdItem(mdText(String(m.role)), mdText(summarizeContent(m.content) || '(空)'));
    }
}
/**
 * /history 命令 - 查看最近的对话历史（只读）
 */
let HistoryCommand = class HistoryCommand {
    _context;
    count;
    async execute() {
        const dbSessionId = this._context.args?.dbSessionId;
        if (dbSessionId == null)
            return mdTitle('无法识别当前会话上下文');
        let handle;
        try {
            handle = await SaverPool_1.SaverPool.getInstance().acquireByDBSessionId(dbSessionId);
        }
        catch (e) {
            return mdTitle('无法获取 saver', mdText((0, scorpio_ai_1.formatError)(e)));
        }
        try {
            const all = await handle.saver.getAllMessages();
            if (all.length === 0)
                return mdTitle('暂无历史记录');
            const n = this.count > 0 ? this.count : 10;
            const slice = all.slice(-n);
            return [
                mdTitle('对话历史', `共 ${all.length} 条，显示最近 ${slice.length} 条`),
                '',
                ...slice.map(formatHistoryLine),
            ].join('\n');
        }
        finally {
            await handle.release();
        }
    }
};
exports.HistoryCommand = HistoryCommand;
__decorate([
    (0, scorpio_ai_1.Arg)('count', {
        description: '显示的消息条数',
        required: false,
        parser: scorpio_ai_1.Parsers.int,
        default: '10',
    }),
    __metadata("design:type", Number)
], HistoryCommand.prototype, "count", void 0);
exports.HistoryCommand = HistoryCommand = __decorate([
    (0, scorpio_ai_1.Command)('history', '查看最近的对话历史')
], HistoryCommand);
/**
 * 获取所有内置命令
 */
function getBuiltInCommands() {
    return [
        new LogCommand(),
        new ClearCommand(),
        new CompactCommand(),
        new StatusCommand(),
        new WorkpathCommand(),
        new AgentCommand(),
        new SaverCommand(),
        new MemoryCommand(),
        new AgendaCommand(),
        new AutoApproveCommand(),
        new TokensCommand(),
        new VersionCommand(),
        new HistoryCommand(),
    ];
}
