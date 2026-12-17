"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PluginLoader = void 0;
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const LoggerService_1 = require("../Core/LoggerService");
const Config_1 = require("../Core/Config");
const ChannelPluginRegistry_1 = require("./ChannelPluginRegistry");
const logger = LoggerService_1.LoggerService.getLogger("PluginLoader.ts");
const BUILTIN_PLUGINS = ["channel.lark", "channel.slack", "channel.wecom", "channel.wechat", "channel.onebot", "channel.xiaoai", "channel.dingtalk", "channel.qq", "channel.yuanbao", "channel.remote-agent"];
function isChannelPlugin(obj) {
    return (obj &&
        obj.kind === "channel" &&
        typeof obj.type === "string" &&
        typeof obj.init === "function");
}
/** 从模块导出中提取渠道插件，三处位置：模块本身 / default / *Plugin 命名导出。 */
function extractPlugin(mod) {
    const candidates = [mod, mod?.default];
    for (const key of Object.keys(mod || {})) {
        if (key.endsWith("Plugin"))
            candidates.push(mod[key]);
    }
    for (const c of candidates) {
        if (isChannelPlugin(c))
            return c;
    }
    return undefined;
}
/**
 * 从内置清单、config.settings.plugins 和本地目录发现渠道插件。
 */
class PluginLoader {
    async loadAll() {
        ChannelPluginRegistry_1.channelPluginRegistry.clear();
        for (const name of BUILTIN_PLUGINS) {
            this.tryLoadModule(name, "built-in");
        }
        const userPlugins = Config_1.config.settings.plugins ?? [];
        for (const entry of userPlugins) {
            this.tryLoadModule(entry, "config");
        }
        this.scanLocalPlugins();
        logger.info(`Loaded ${ChannelPluginRegistry_1.channelPluginRegistry.size} channel plugin(s): [${ChannelPluginRegistry_1.channelPluginRegistry.keys().join(", ")}]`);
    }
    loadPlugin(moduleOrPath) {
        return this.tryLoadModule(moduleOrPath, "runtime");
    }
    tryLoadModule(nameOrPath, source) {
        try {
            const mod = require(nameOrPath);
            const plugin = extractPlugin(mod);
            if (!plugin) {
                logger.warn(`[${source}] Module "${nameOrPath}" does not export a valid channel plugin`);
                return undefined;
            }
            if (ChannelPluginRegistry_1.channelPluginRegistry.register(plugin)) {
                logger.info(`[${source}] Loaded channel plugin "${plugin.type}" from "${nameOrPath}"`);
            }
            return plugin;
        }
        catch (e) {
            logger.warn(`[${source}] Failed to load plugin "${nameOrPath}": ${e?.message}`);
            return undefined;
        }
    }
    scanLocalPlugins() {
        const pluginsDir = Config_1.config.getConfigPath("plugins", true);
        if (!fs_1.default.existsSync(pluginsDir))
            return;
        const entries = fs_1.default.readdirSync(pluginsDir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const pluginPath = path_1.default.join(pluginsDir, entry.name);
            const indexPath = path_1.default.join(pluginPath, "index.js");
            if (fs_1.default.existsSync(indexPath)) {
                this.tryLoadModule(pluginPath, "local");
            }
        }
    }
}
exports.PluginLoader = PluginLoader;
