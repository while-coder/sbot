"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.filesystemRoutes = exports.FilesystemRoutes = void 0;
const express_1 = __importDefault(require("express"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const multer_1 = __importDefault(require("multer"));
const FsApi_1 = require("../FsApi");
const git_1 = require("../helpers/git");
const utils_1 = require("../../utils");
class FilesystemRoutes {
    fsApi = new FsApi_1.FsApi();
    register(app, _ctx) {
        const fsApi = this.fsApi;
        const upload = (0, multer_1.default)({ dest: os_1.default.tmpdir() });
        app.get('/api/fs/list', (0, utils_1.api)(req => fsApi.listDir(req.query.path)));
        app.get('/api/fs/quickdirs', (0, utils_1.api)(() => fsApi.quickDirs()));
        app.get('/api/fs/drives', (0, utils_1.api)(() => fsApi.listDrives()));
        app.post('/api/fs/mkdir', (0, utils_1.api)(req => fsApi.mkdir((req.body || {}).path)));
        app.delete('/api/fs/entry', (0, utils_1.api)(req => fsApi.deleteEntry(req.query.path)));
        app.post('/api/fs/upload', upload.single('file'), (0, utils_1.api)(async (req) => {
            const dir = (req.body?.dir ?? req.query.dir);
            const overwriteValue = req.body?.overwrite ?? req.query.overwrite;
            const overwrite = overwriteValue === true || overwriteValue === '1' || overwriteValue === 'true';
            const file = req.file;
            if (!file)
                (0, utils_1.throwBad)('file is required');
            try {
                return await fsApi.uploadFile(dir, file.originalname, file.path, { overwrite });
            }
            finally {
                try {
                    await fs_1.default.promises.unlink(file.path);
                }
                catch { }
            }
        }));
        app.post('/api/fs/entry', (0, utils_1.api)(req => {
            const { path: filePath, content } = req.body || {};
            return fsApi.createFile(filePath, content ?? '');
        }));
        app.put('/api/fs/entry', express_1.default.json({ limit: '2mb' }), (0, utils_1.api)(req => {
            const { path: filePath, content, expectedMtime } = req.body || {};
            return fsApi.writeFile(filePath, content ?? '', { expectedMtime });
        }));
        app.get('/api/fs/entry', (0, utils_1.api)(req => {
            const filePath = req.query.path;
            const entryType = req.query.type || '';
            const recursive = req.query.recursive === '1' || req.query.recursive === 'true';
            if (entryType === 'tree')
                return fsApi.listTree(filePath, recursive);
            if (entryType === 'read') {
                return fsApi.readFile(filePath, {
                    ...(0, utils_1.parseRangeQuery)(req),
                    chunk: req.query.offset != null || req.query.limit != null,
                });
            }
            (0, utils_1.throwBad)('type must be "tree" or "read"');
        }));
        // 资源管理器：直接下载文件原始内容
        app.get('/api/fs/entry/raw', async (req, res) => {
            try {
                const filePath = req.query.path;
                const { path: target } = fsApi.resolve(filePath);
                const stat = await fs_1.default.promises.stat(target).catch(() => null);
                if (!stat?.isFile()) {
                    res.status(404).json({ ok: false, message: `File not found: ${target}` });
                    return;
                }
                const fileName = path_1.default.basename(target);
                const encoded = encodeURIComponent(fileName);
                res.setHeader('Content-Disposition', `inline; filename="${fileName.replace(/"/g, '\\"')}"; filename*=UTF-8''${encoded}`);
                res.sendFile(path_1.default.resolve(target), { dotfiles: 'allow' });
            }
            catch (e) {
                res.status(e?.status ?? 404).json({ ok: false, message: e?.message ?? 'not found' });
            }
        });
        app.get('/api/git/status', (0, utils_1.api)(async (req) => {
            const root = req.query.root ?? '';
            if (!root.trim())
                (0, utils_1.throwBad)('root is required');
            const { target } = (0, utils_1.resolveExistingDir)(root.trim());
            const gitRoot = await git_1.gitHelper.resolveGitRoot(target);
            if (!gitRoot)
                return { root: target, items: [] };
            const stdout = await git_1.gitHelper.runGit(gitRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
            let branch = (await git_1.gitHelper.runGit(gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
            if (branch === 'HEAD') {
                const short = (await git_1.gitHelper.runGit(gitRoot, ['rev-parse', '--short', 'HEAD']).catch(() => '')).trim();
                branch = short ? `detached:${short}` : branch;
            }
            return { root: gitRoot, branch, items: git_1.gitHelper.parseStatus(stdout) };
        }));
        app.get('/api/git/diff', (0, utils_1.api)(async (req) => {
            const root = req.query.root ?? '';
            const rel = req.query.path ?? '';
            const full = req.query.full === '1' || req.query.full === 'true';
            if (!root.trim())
                (0, utils_1.throwBad)('root is required');
            const { target } = (0, utils_1.resolveExistingDir)(root.trim());
            const gitRoot = await git_1.gitHelper.resolveGitRoot(target);
            if (!gitRoot)
                return { root: target, path: rel, diff: '' };
            const relPath = (0, utils_1.safeRelPath)(rel);
            const absPath = path_1.default.resolve(gitRoot, relPath);
            if (!(0, utils_1.isPathInside)(gitRoot, absPath))
                (0, utils_1.throwBad)('Invalid path');
            const diffArgs = ['diff', '--no-ext-diff', '--text', '--find-renames'];
            if (full)
                diffArgs.push('--unified=999999');
            diffArgs.push('HEAD', '--', relPath);
            let diff = await git_1.gitHelper.runGit(gitRoot, diffArgs);
            if (!diff.trim()) {
                const isTracked = await git_1.gitHelper.runGit(gitRoot, ['ls-files', '--error-unmatch', '--', relPath])
                    .then(() => true)
                    .catch(() => false);
                if (!isTracked && fs_1.default.existsSync(absPath)) {
                    const stat = fs_1.default.statSync(absPath);
                    if (stat.isFile() && stat.size <= utils_1.MAX_FILE_READ_SIZE) {
                        const buf = fs_1.default.readFileSync(absPath);
                        diff = `Untracked file: ${relPath}\n\n${buf.includes(0) ? '[binary file]' : buf.toString('utf-8')}`;
                    }
                    else if (stat.isFile()) {
                        diff = `Untracked file: ${relPath}\n\n[file too large: ${stat.size} bytes]`;
                    }
                }
            }
            return { root: gitRoot, path: relPath, diff };
        }));
    }
}
exports.FilesystemRoutes = FilesystemRoutes;
exports.filesystemRoutes = new FilesystemRoutes();
