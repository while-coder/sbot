"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.logRoutes = exports.LogRoutes = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const Config_1 = require("../../Core/Config");
const utils_1 = require("../../utils");
class LogRoutes {
    register(app, _ctx) {
        const logsDir = Config_1.config.getConfigPath('logs', true);
        // 列出日志文件
        app.get('/api/logs', (0, utils_1.api)(async () => {
            const files = await fs_1.default.promises.readdir(logsDir);
            return files
                .filter(f => f.endsWith('.log'))
                .sort()
                .reverse();
        }));
        // 校验并解析日志文件路径，非法或不存在时抛 400
        const resolveLogFile = (filename) => {
            if (!filename.endsWith('.log') || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
                (0, utils_1.throwBad)('Invalid filename');
            }
            const filepath = path_1.default.join(logsDir, filename);
            if (!fs_1.default.existsSync(filepath))
                (0, utils_1.throwBad)('File not found');
            return filepath;
        };
        // 下载整个日志文件（原始内容，作为附件）
        app.get('/api/logs/:filename/download', (req, res) => {
            try {
                const filename = req.params.filename;
                const filepath = resolveLogFile(filename);
                const encoded = encodeURIComponent(filename);
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '\\"')}"; filename*=UTF-8''${encoded}`);
                // logsDir 位于 ~/.sbot(-dev) 下，路径段以 "." 开头；send 默认 dotfiles:'ignore'
                // 会把整条路径当 dotfile 直接 404，必须显式 allow（filesystem.ts 下载同理）。
                res.sendFile(path_1.default.resolve(filepath), { dotfiles: 'allow' });
            }
            catch (e) {
                res.status(e?.status ?? 404).json({ success: false, message: e?.message ?? 'not found' });
            }
        });
        // 读取指定日志文件内容（支持 tail 行数）
        app.get('/api/logs/:filename', (0, utils_1.api)(async (req) => {
            const filename = req.params.filename;
            const filepath = resolveLogFile(filename);
            const tail = parseInt(req.query.tail || '', 10);
            const level = (req.query.level || '').toUpperCase();
            const keyword = req.query.keyword || '';
            const content = await fs_1.default.promises.readFile(filepath, 'utf-8');
            let lines = content.split('\n');
            if (level) {
                lines = lines.filter(l => l.includes(`[${level}]`));
            }
            if (keyword) {
                const kw = keyword.toLowerCase();
                lines = lines.filter(l => l.toLowerCase().includes(kw));
            }
            if (tail > 0) {
                lines = lines.slice(-tail);
            }
            return { filename, lines };
        }));
    }
}
exports.LogRoutes = LogRoutes;
exports.logRoutes = new LogRoutes();
