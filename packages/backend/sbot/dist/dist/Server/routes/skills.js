"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.skillRoutes = exports.SkillRoutes = void 0;
const path_1 = __importDefault(require("path"));
const Config_1 = require("../../Core/Config");
const GlobalSkillService_1 = require("../../Agent/GlobalSkillService");
const skillsHelpers_1 = require("../helpers/skillsHelpers");
const utils_1 = require("../../utils");
class SkillRoutes {
    register(app, _ctx) {
        // ── 全局 Skills ──
        app.get('/api/skills', (0, utils_1.api)(() => {
            const allSkills = GlobalSkillService_1.globalSkillService.getAllSkills();
            const dirsMap = (0, GlobalSkillService_1.getSkillsDirsMap)();
            return allSkills.map((s) => {
                const normalizedPath = path_1.default.normalize(s.path);
                let source = 'unknown';
                for (const [name, dir] of Object.entries(dirsMap)) {
                    if (normalizedPath.startsWith(path_1.default.normalize(dir))) {
                        source = name;
                        break;
                    }
                }
                return {
                    path: s.path,
                    name: s.name,
                    description: s.description,
                    source,
                    dirName: path_1.default.basename(s.path),
                };
            });
        }));
        app.delete('/api/skills/:name', (0, utils_1.api)(req => {
            const result = skillsHelpers_1.skillHelper.delete(Config_1.config.getSkillsPath(), req.params.name);
            (0, GlobalSkillService_1.refreshGlobalSkillService)();
            return result;
        }));
        // ── Agent Skills ──
        app.get('/api/agents/:name/skills', (0, utils_1.api)(req => {
            const agentName = req.params.name;
            let agent;
            try {
                agent = Config_1.config.getAgent(agentName);
            }
            catch { /* not found */ }
            const dirsMap = (0, GlobalSkillService_1.getSkillsDirsMap)();
            const allGlobalSkills = GlobalSkillService_1.globalSkillService.getAllSkills();
            const skills = agent?.skills;
            const matchedSkills = skills === '*'
                ? allGlobalSkills
                : (skills || [])
                    .map(name => allGlobalSkills.find((s) => s.name === name))
                    .filter((s) => !!s);
            const globals = matchedSkills.map(s => {
                const normalizedPath = path_1.default.normalize(s.path);
                let source = 'unknown';
                for (const [sourceName, dir] of Object.entries(dirsMap)) {
                    if (normalizedPath.startsWith(path_1.default.normalize(dir))) {
                        source = sourceName;
                        break;
                    }
                }
                return {
                    path: s.path,
                    name: s.name,
                    description: s.description,
                    source,
                    dirName: path_1.default.basename(s.path),
                };
            });
            return {
                globals,
                skills: skillsHelpers_1.skillHelper.list(Config_1.config.getAgentSkillsPath(agentName)).map((s) => ({ ...s, source: 'agent' })),
            };
        }));
        app.put('/api/agents/:name/skills/:skillName', (0, utils_1.api)(req => {
            if (!req.body.content) {
                const e = new Error('Missing content');
                e.status = 400;
                throw e;
            }
            return skillsHelpers_1.skillHelper.save(Config_1.config.getAgentSkillsPath(req.params.name), req.params.skillName, req.body.content);
        }));
        app.delete('/api/agents/:name/skills/:skillName', (0, utils_1.api)(req => skillsHelpers_1.skillHelper.delete(Config_1.config.getAgentSkillsPath(req.params.name), req.params.skillName)));
    }
}
exports.SkillRoutes = SkillRoutes;
exports.skillRoutes = new SkillRoutes();
