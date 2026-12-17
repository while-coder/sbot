"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.promptTreeHelper = exports.PromptTreeHelper = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
function dirFirstByName(a, b) {
    if (a.isDirectory() !== b.isDirectory())
        return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
}
class PromptTreeHelper {
    PROMPTS_DIR = path_1.default.resolve(__dirname, '../../../prompts');
    buildFromRoots(defaultDirs, userBaseDir = '') {
        let result = [];
        for (const dir of defaultDirs) {
            result = this.mergeDefaults(result, this.build(dir));
        }
        if (userBaseDir && fs_1.default.existsSync(userBaseDir)) {
            result = this.overlayUser(result, this.build(userBaseDir));
        }
        return this.sortNodes(result);
    }
    resolveDefault(defaultDirs, relPath) {
        return defaultDirs
            .map(dir => path_1.default.join(dir, relPath))
            .find(filePath => fs_1.default.existsSync(filePath));
    }
    build(dir, basePath = '', userBaseDir = '') {
        if (!fs_1.default.existsSync(dir))
            return [];
        const entries = fs_1.default.readdirSync(dir, { withFileTypes: true }).sort(dirFirstByName);
        const result = [];
        const seen = new Set();
        for (const entry of entries) {
            const relPath = basePath ? `${basePath}/${entry.name}` : entry.name;
            seen.add(entry.name);
            if (entry.isDirectory()) {
                const children = this.build(path_1.default.join(dir, entry.name), relPath, userBaseDir);
                const anyOverride = children.some(c => c.isOverride || c.isUserOnly || c.children?.some(cc => cc.isOverride || cc.isUserOnly));
                result.push({ name: entry.name, type: 'dir', path: relPath, isOverride: anyOverride, children });
            }
            else if (entry.isFile()) {
                const isOverride = userBaseDir ? fs_1.default.existsSync(path_1.default.join(userBaseDir, relPath)) : false;
                result.push({ name: entry.name, type: 'file', path: relPath, isOverride });
            }
        }
        if (userBaseDir) {
            const userDir = basePath ? path_1.default.join(userBaseDir, basePath) : userBaseDir;
            if (fs_1.default.existsSync(userDir)) {
                const userEntries = fs_1.default.readdirSync(userDir, { withFileTypes: true })
                    .filter(e => !seen.has(e.name))
                    .sort(dirFirstByName);
                for (const entry of userEntries) {
                    const relPath = basePath ? `${basePath}/${entry.name}` : entry.name;
                    if (entry.isDirectory()) {
                        const children = this.build(path_1.default.join(userDir, entry.name), relPath, userBaseDir);
                        result.push({ name: entry.name, type: 'dir', path: relPath, isUserOnly: true, children });
                    }
                    else if (entry.isFile()) {
                        result.push({ name: entry.name, type: 'file', path: relPath, isUserOnly: true });
                    }
                }
            }
        }
        return result;
    }
    mergeDefaults(base, extra) {
        const result = [...base];
        for (const node of extra) {
            const current = result.find(item => item.name === node.name && item.type === node.type);
            if (!current) {
                result.push(node);
            }
            else if (node.type === 'dir') {
                current.children = this.mergeDefaults(current.children ?? [], node.children ?? []);
            }
        }
        return this.sortNodes(result);
    }
    overlayUser(defaults, users) {
        const result = [...defaults];
        for (const user of users) {
            const current = result.find(item => item.name === user.name && item.type === user.type);
            if (!current) {
                result.push(this.markUserOnly(user));
            }
            else if (user.type === 'dir') {
                current.children = this.overlayUser(current.children ?? [], user.children ?? []);
                current.isOverride = current.children.some(item => item.isOverride || item.isUserOnly);
            }
            else {
                current.isOverride = true;
            }
        }
        return this.sortNodes(result);
    }
    markUserOnly(node) {
        return {
            ...node,
            isUserOnly: true,
            children: node.children?.map(child => this.markUserOnly(child)),
        };
    }
    sortNodes(nodes) {
        return nodes.sort((a, b) => {
            if (a.type !== b.type)
                return a.type === 'dir' ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
    }
}
exports.PromptTreeHelper = PromptTreeHelper;
exports.promptTreeHelper = new PromptTreeHelper();
