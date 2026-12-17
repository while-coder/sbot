"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_WORKSPACE_CONTEXT_NAMES = void 0;
exports.loadWorkspaceContext = loadWorkspaceContext;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
exports.DEFAULT_WORKSPACE_CONTEXT_NAMES = ['SBOT.md', 'AGENTS.md'];
const MAX_FILE_SIZE = 10 * 1024; // 10KB
const DEFAULT_MAX_LEVELS = 3;
/**
 * 从 workPath 开始，向上扫描最多 maxLevels 级父目录，查找上下文文件。
 * 文件名匹配大小写不敏感（SBOT.md / sbot.md / Sbot.md 等价）。
 * 返回按层级从高到低排列（根目录在前，workPath 在后）。
 */
function loadWorkspaceContext(workPath, fileNames = exports.DEFAULT_WORKSPACE_CONTEXT_NAMES, maxLevels = DEFAULT_MAX_LEVELS) {
    if (fileNames.length === 0)
        return [];
    const lowerPriority = fileNames.map(n => n.toLowerCase());
    const results = [];
    let currentDir = path_1.default.resolve(workPath);
    const root = path_1.default.parse(currentDir).root;
    for (let level = 0; level <= maxLevels; level++) {
        const found = findContextFile(currentDir, lowerPriority);
        if (found) {
            const result = readAndValidate(found, level);
            if (result)
                results.push(result);
        }
        const parentDir = path_1.default.dirname(currentDir);
        if (parentDir === currentDir || parentDir === root)
            break;
        currentDir = parentDir;
    }
    return results.reverse();
}
/** 大小写不敏感匹配：按 lowerPriority 顺序返回目录里第一个命中的文件。 */
function findContextFile(dir, lowerPriority) {
    let entries;
    try {
        entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return null;
    }
    const filesByLower = new Map();
    for (const e of entries) {
        if (e.isFile())
            filesByLower.set(e.name.toLowerCase(), e.name);
    }
    for (const lower of lowerPriority) {
        const actual = filesByLower.get(lower);
        if (actual)
            return path_1.default.join(dir, actual);
    }
    return null;
}
function readAndValidate(filePath, level) {
    try {
        const stat = fs_1.default.statSync(filePath);
        let content;
        if (stat.size > MAX_FILE_SIZE) {
            const buf = Buffer.alloc(MAX_FILE_SIZE);
            const fd = fs_1.default.openSync(filePath, 'r');
            fs_1.default.readSync(fd, buf, 0, MAX_FILE_SIZE, 0);
            fs_1.default.closeSync(fd);
            content = buf.toString('utf-8') + '\n... [truncated]';
        }
        else {
            content = fs_1.default.readFileSync(filePath, 'utf-8');
        }
        return { path: filePath, content, level };
    }
    catch {
        return null;
    }
}
