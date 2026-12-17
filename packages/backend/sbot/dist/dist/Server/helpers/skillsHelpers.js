"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.skillHelper = exports.SkillHelper = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const agent_skill_1 = require("agent.skill");
class SkillHelper {
    list(skillsDir) {
        if (!fs_1.default.existsSync(skillsDir))
            return [];
        const svc = new agent_skill_1.SkillService("");
        svc.registerSkillsDir(skillsDir);
        return svc.getAllSkills().map(s => ({
            path: s.path,
            name: s.name,
            description: s.description,
            dirName: path_1.default.basename(s.path),
        }));
    }
    save(skillsDir, name, content) {
        const skillDir = path_1.default.join(skillsDir, name);
        if (!fs_1.default.existsSync(skillDir))
            fs_1.default.mkdirSync(skillDir, { recursive: true });
        fs_1.default.writeFileSync(path_1.default.join(skillDir, 'SKILL.md'), content, 'utf-8');
        return { name };
    }
    delete(skillsDir, name) {
        const skillDir = path_1.default.join(skillsDir, name);
        if (fs_1.default.existsSync(skillDir))
            fs_1.default.rmSync(skillDir, { recursive: true, force: true });
        return { name };
    }
}
exports.SkillHelper = SkillHelper;
exports.skillHelper = new SkillHelper();
