"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.channelPluginRegistry = exports.ChannelPluginRegistry = void 0;
const LoggerService_1 = require("../Core/LoggerService");
const logger = LoggerService_1.LoggerService.getLogger("ChannelPluginRegistry");
/**
 * Channel 插件注册表。
 * 由 PluginLoader 发现插件后 register；ChannelManager 据此查找/列举。
 */
class ChannelPluginRegistry {
    plugins = new Map();
    /** 重新发现前清空（reload 时全量重建）。 */
    clear() {
        this.plugins.clear();
    }
    register(plugin) {
        if (this.plugins.has(plugin.type)) {
            logger.warn(`Channel plugin type "${plugin.type}" already registered, skipping`);
            return false;
        }
        this.plugins.set(plugin.type, plugin);
        return true;
    }
    get(type) {
        return this.plugins.get(type);
    }
    list() {
        return [...this.plugins.values()];
    }
    get size() {
        return this.plugins.size;
    }
    keys() {
        return [...this.plugins.keys()];
    }
}
exports.ChannelPluginRegistry = ChannelPluginRegistry;
exports.channelPluginRegistry = new ChannelPluginRegistry();
