"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.promptRoutes = exports.PromptRoutes = void 0;
const agent_agenda_1 = require("agent.agenda");
const agent_memory_1 = require("agent.memory");
const agent_skill_1 = require("agent.skill");
const Config_1 = require("../../Core/Config");
const promptTree_1 = require("../helpers/promptTree");
const utils_1 = require("../../utils");
class PromptRoutes {
    register(app, _ctx) {
        const defaultDirs = [
            promptTree_1.promptTreeHelper.PROMPTS_DIR,
            (0, agent_skill_1.getSkillPromptsDir)(),
            (0, agent_memory_1.getMemoryPromptsDir)(),
            (0, agent_agenda_1.getAgendaPromptsDir)(),
        ];
        app.get('/api/prompts/files', (0, utils_1.api)(req => {
            const prefix = (req.query.prefix || '').replace(/\\/g, '/').replace(/\/$/, '');
            const userBaseDir = Config_1.config.getConfigPath('prompts', true);
            const tree = promptTree_1.promptTreeHelper.buildFromRoots(defaultDirs, userBaseDir);
            const flatten = (nodes) => {
                const out = [];
                for (const n of nodes) {
                    if (n.type === 'file')
                        out.push({ path: n.path, ...(n.isUserOnly ? { isUserOnly: true } : {}) });
                    else if (n.children)
                        out.push(...flatten(n.children));
                }
                return out;
            };
            if (prefix) {
                const segments = prefix.split('/');
                let nodes = tree;
                for (const seg of segments) {
                    const dir = nodes.find(n => n.type === 'dir' && n.name === seg);
                    if (!dir || !dir.children)
                        return [];
                    nodes = dir.children;
                }
                return flatten(nodes);
            }
            return flatten(tree);
        }));
    }
}
exports.PromptRoutes = PromptRoutes;
exports.promptRoutes = new PromptRoutes();
