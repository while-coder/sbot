"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingsCrudHelper = exports.SettingsCrudHelper = void 0;
const crypto_1 = require("crypto");
const Config_1 = require("../../Core/Config");
const utils_1 = require("../../utils");
/** 剥离 body 中混入的 id 字段：id 是 map 的键（URL 路径参数），不属于配置体。 */
function stripBodyId(req) {
    delete req.body?.id;
}
class SettingsCrudHelper {
    /** 注册标准 Settings CRUD 路由 (POST/PUT/DELETE) */
    register(app, section, opts) {
        const label = opts?.label ?? section.charAt(0).toUpperCase() + section.slice(1, -1);
        const checkOnUpdate = opts?.checkOnUpdate ?? true;
        const checkOnDelete = opts?.checkOnDelete ?? false;
        const getSettings = opts?.getSettings ?? (() => Config_1.config.settings);
        const getSection = () => {
            const s = Config_1.config.settings;
            if (!s[section])
                s[section] = {};
            return s[section];
        };
        app.post(`/api/settings/${section}`, (0, utils_1.api)(async (req) => {
            const map = getSection();
            let id = (0, crypto_1.randomUUID)();
            while (map[id])
                id = (0, crypto_1.randomUUID)();
            stripBodyId(req);
            const body = opts?.createDefaults ? { ...opts.createDefaults(), ...req.body } : req.body;
            map[id] = body;
            Config_1.config.saveSettings();
            await opts?.afterSave?.(id);
            return opts?.createReturn ? opts.createReturn(id, body) : getSettings();
        }));
        app.put(`/api/settings/${section}/:id`, (0, utils_1.api)(async (req) => {
            const id = req.params.id;
            const map = getSection();
            if (checkOnUpdate && !map[id])
                (0, utils_1.throwBad)(`${label} "${id}" not found`);
            stripBodyId(req);
            map[id] = req.body;
            Config_1.config.saveSettings();
            await opts?.afterSave?.(id);
            return opts?.createReturn ? opts.createReturn(id, req.body) : getSettings();
        }));
        app.delete(`/api/settings/${section}/:id`, (0, utils_1.api)(async (req) => {
            const id = req.params.id;
            const map = getSection();
            if (checkOnDelete && !map[id])
                (0, utils_1.throwBad)(`${label} "${id}" not found`);
            await opts?.beforeDelete?.(id);
            delete map[id];
            Config_1.config.saveSettings();
            await opts?.afterDelete?.(id);
            await opts?.afterSave?.(id);
            return getSettings();
        }));
    }
}
exports.SettingsCrudHelper = SettingsCrudHelper;
exports.settingsCrudHelper = new SettingsCrudHelper();
