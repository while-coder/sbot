"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.gitHelper = exports.GitHelper = void 0;
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const execFileAsync = (0, util_1.promisify)(child_process_1.execFile);
class GitHelper {
    async runGit(cwd, args) {
        const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 10000,
            maxBuffer: 30 * 1024 * 1024,
        });
        return String(stdout);
    }
    async resolveGitRoot(dir) {
        try {
            const root = (await this.runGit(dir, ['rev-parse', '--show-toplevel'])).trim();
            return root ? path_1.default.resolve(root) : null;
        }
        catch {
            return null;
        }
    }
    parseStatus(output) {
        const records = output.split('\0').filter(Boolean);
        const items = [];
        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            if (rec.length < 4)
                continue;
            const x = rec[0] ?? ' ';
            const y = rec[1] ?? ' ';
            const status = `${x}${y}`;
            const itemPath = rec.slice(3);
            let oldPath;
            if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < records.length) {
                oldPath = records[++i];
            }
            items.push({
                path: itemPath,
                oldPath,
                status,
                staged: x !== ' ' && x !== '?' && x !== '!',
                unstaged: y !== ' ' && y !== '!',
                untracked: status === '??',
            });
        }
        return items;
    }
}
exports.GitHelper = GitHelper;
exports.gitHelper = new GitHelper();
