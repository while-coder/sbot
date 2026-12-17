"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.globalSkillService = void 0;
exports.getSkillsDirsMap = getSkillsDirsMap;
exports.initGlobalSkillService = initGlobalSkillService;
exports.refreshGlobalSkillService = refreshGlobalSkillService;
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const scorpio_ai_1 = require("scorpio.ai");
const agent_skill_1 = require("agent.skill");
const Config_js_1 = require("../Core/Config.js");
const promptOverrides = Config_js_1.config.getConfigPath('prompts', true);
exports.globalSkillService = new agent_skill_1.SkillService((0, agent_skill_1.loadSkillPrompt)('skills/system.txt', promptOverrides), scorpio_ai_1.GlobalLoggerService.getLoggerService());
/**
 * 获取所有 Skills 目录映射（来源名 → 路径）
 * - builtin: 内置 skills
 * - user: 用户配置目录 ~/.sbot/skills
 * - .agents: ~/.agents/skills
 * - .claude: ~/.claude/skills
 */
function getSkillsDirsMap() {
    return {
        '内置': path_1.default.join(__dirname, '../../skills'),
        'Agents': path_1.default.join(os_1.default.homedir(), '.agents/skills'),
        'Claude Code': path_1.default.join(os_1.default.homedir(), '.claude/skills'),
        '全局': Config_js_1.config.getSkillsPath(),
    };
}
function initGlobalSkillService() {
    for (const dir of Object.values(getSkillsDirsMap())) {
        exports.globalSkillService.registerSkillsDir(dir);
    }
}
function refreshGlobalSkillService() {
    exports.globalSkillService.reset();
    for (const dir of Object.values(getSkillsDirsMap())) {
        exports.globalSkillService.registerSkillsDir(dir);
    }
}
