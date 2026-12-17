"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_FILE_READ_SIZE = void 0;
exports.throwBad = throwBad;
exports.toPlain = toPlain;
exports.dirFirstByName = dirFirstByName;
exports.resolveExistingDir = resolveExistingDir;
exports.safeRelPath = safeRelPath;
exports.isPathInside = isPathInside;
exports.parseRangeQuery = parseRangeQuery;
exports.toJsonSchema = toJsonSchema;
exports.api = api;
exports.getSessionName = getSessionName;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const zod_1 = require("zod");
const LoggerService_1 = require("./Core/LoggerService");
const ChannelDataService_1 = require("./Session/ChannelDataService");
const logger = LoggerService_1.LoggerService.getLogger('HttpServer.ts');
/** 资源管理器 / 文件读取最大字节数 */
exports.MAX_FILE_READ_SIZE = 10 * 1024 * 1024;
/** 统一 400 异常 */
function throwBad(msg) {
    const e = new Error(msg);
    e.status = 400;
    throw e;
}
/** 兼容 sequelize Model 与 plain 对象，统一转 JSON 可序列化的纯对象 */
function toPlain(row) {
    const r = row;
    return typeof r.toJSON === 'function' ? r.toJSON() : row;
}
/** 目录优先、再按名称排序 */
function dirFirstByName(a, b) {
    if (a.isDirectory() !== b.isDirectory())
        return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
}
/**
 * 解析用户传入路径并校验为存在的目录。返回 stat 一并避免重复 syscall。
 * 路径不存在或不是目录时抛 400。
 */
function resolveExistingDir(input) {
    const target = path_1.default.resolve(input);
    let stat;
    try {
        stat = fs_1.default.statSync(target);
    }
    catch {
        throwBad(`Path does not exist: ${target}`);
    }
    if (!stat.isDirectory())
        throwBad(`Path does not exist: ${target}`);
    return { target, stat };
}
/**
 * 安全相对路径校验：拒绝绝对路径与 .. 越界。供 prompts/skills 等需要拼接基准目录的接口使用。
 */
function safeRelPath(relPath) {
    if (!relPath?.trim())
        throwBad('path is required');
    const normalized = path_1.default.normalize(relPath.trim()).replace(/\\/g, '/');
    if (normalized.startsWith('..') || path_1.default.isAbsolute(normalized))
        throwBad('Invalid path');
    return normalized;
}
function isPathInside(base, target) {
    const rel = path_1.default.relative(base, target);
    return rel === '' || (!rel.startsWith('..') && !path_1.default.isAbsolute(rel));
}
function parseRangeQuery(req) {
    const offset = req.query.offset != null ? Number(req.query.offset) : undefined;
    const limit = req.query.limit != null ? Number(req.query.limit) : undefined;
    return {
        offset: Number.isFinite(offset) ? offset : undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
    };
}
/** 将工具的 schema 统一转换为 JSON Schema 纯对象 */
function toJsonSchema(schema) {
    if (schema && typeof schema.parse === 'function') {
        return zod_1.z.toJSONSchema(schema);
    }
    return schema;
}
/** 统一异常包装：捕获异常并返回标准 JSON 响应 */
function api(fn) {
    return async (req, res) => {
        const start = Date.now();
        logger.debug(`${req.method} ${req.path} body=${JSON.stringify(req.body)} query=${JSON.stringify(req.query)}`);
        try {
            const result = await fn(req, res);
            if (!res.headersSent)
                res.json({ success: true, data: result ?? null });
        }
        catch (e) {
            const status = e.status ?? 500;
            res.status(status).json({ success: false, message: e.message });
            logger.warn(`${req.method} ${req.path} ${status} ${Date.now() - start}ms — ${e.message}`);
        }
    };
}
/**
 * 全局取会话可读名：sessionName → autoSessionName → sessionId → String(id)。
 * 内部 try-catch，查不到或出错时回退：有 id 用 String(id)，id 为空用 "?"。
 * 永不返回空串，调用方无需再 `|| "?"` 兜底。任何文件 `import { getSessionName }` 即可。
 */
async function getSessionName(id) {
    const fallback = id == null ? '?' : String(id);
    try {
        const row = await ChannelDataService_1.channelDataService.getSession(id);
        return row ? (row.sessionName || row.autoSessionName || row.sessionId || fallback) : fallback;
    }
    catch {
        return fallback;
    }
}
