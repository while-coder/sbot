"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadPrompt = loadPrompt;
exports.loadPromptMeta = loadPromptMeta;
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const Config_1 = require("./Config");
const PROMPTS_BASE = path_1.default.resolve(__dirname, '../../prompts');
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
function parseFrontmatter(raw) {
    const match = raw.match(FRONTMATTER_RE);
    if (!match)
        return { vars: [], body: raw };
    const body = raw.slice(match[0].length);
    const vars = [];
    let inVars = false;
    for (const line of match[1].split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed === 'vars:') {
            inVars = true;
            continue;
        }
        if (inVars) {
            const m = trimmed.match(/^(\w+):\s*(.*)$/);
            if (m) {
                vars.push({ name: m[1], description: m[2].trim() });
            }
            else {
                inVars = false;
            }
        }
    }
    return { vars, body };
}
function resolvePromptPath(relPath) {
    const userPath = Config_1.config.getConfigPath(`prompts/${relPath}`);
    if (fs_1.default.existsSync(userPath))
        return userPath;
    const defaultPath = path_1.default.join(PROMPTS_BASE, relPath);
    if (fs_1.default.existsSync(defaultPath))
        return defaultPath;
    throw new Error(`Prompt file not found: ${relPath}`);
}
/**
 * Load a prompt file, with user override support.
 * Checks ~/.sbot/prompts/{relPath} first; falls back to the bundled prompts/ directory.
 */
function loadPrompt(relPath, vars) {
    const filePath = resolvePromptPath(relPath);
    const raw = fs_1.default.readFileSync(filePath, 'utf-8').trim();
    const { body } = parseFrontmatter(raw);
    let text = body.trim();
    if (vars) {
        for (const [k, v] of Object.entries(vars)) {
            text = text.replaceAll(`{${k}}`, v);
        }
    }
    return text;
}
/**
 * Load prompt metadata (vars declarations from frontmatter).
 * Used by admin API to display available template variables.
 */
function loadPromptMeta(relPath, filePath) {
    const resolved = filePath ?? resolvePromptPath(relPath);
    const raw = fs_1.default.readFileSync(resolved, 'utf-8').trim();
    const { vars, body } = parseFrontmatter(raw);
    return { vars, body: body.trim() };
}
