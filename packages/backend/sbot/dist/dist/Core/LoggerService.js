"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.log4js = exports.LoggerService = exports.PrefixedLogger = void 0;
const path_1 = __importDefault(require("path"));
const log4js_1 = __importDefault(require("log4js"));
exports.log4js = log4js_1.default;
const scorpio_ai_1 = require("scorpio.ai");
const Config_1 = require("./Config");
// 确保日志目录存在并获取路径
const logsDir = Config_1.config.getConfigPath("logs", true);
// 配置 log4js
log4js_1.default.configure({
    appenders: {
        console: {
            type: "console",
            layout: {
                type: "pattern",
                pattern: "[%d{yyyy-MM-dd hh:mm:ss:SSS}] [%p] %c:%l - %m",
            },
        },
        file: {
            type: "dateFile",
            encoding: "utf-8",
            filename: path_1.default.join(logsDir, "log"),
            alwaysIncludePattern: true,
            numBackups: 7,
            pattern: "yyyy-MM-dd.log",
            layout: {
                type: "pattern",
                pattern: "[%d{yyyy-MM-dd hh:mm:ss}][%p] %c:%l - %m",
            },
        },
    },
    categories: {
        default: {
            enableCallStack: true,
            appenders: ["console", "file"],
            level: process.env.LOG_LEVEL || (process.env.NODE_ENV === "production" ? "INFO" : "ALL"),
        },
    },
});
/**
 * Log4js Logger 包装器，实现 ILogger 接口
 */
class Log4jsLoggerAdapter {
    logger;
    constructor(logger) {
        this.logger = logger;
    }
    debug(message, ...args) {
        this.logger.debug(message, ...args);
    }
    info(message, ...args) {
        this.logger.info(message, ...args);
    }
    warn(message, ...args) {
        this.logger.warn(message, ...args);
    }
    error(message, ...args) {
        this.logger.error(message, ...args);
    }
}
/**
 * 带前缀的 Logger 包装器，实现 ILogger 接口
 * 用于多实例场景（如每个 channel 插件）区分日志来源
 */
class PrefixedLogger {
    logger;
    prefix;
    constructor(logger, prefix) {
        this.logger = logger;
        this.prefix = prefix;
    }
    debug(message, ...args) {
        this.logger.debug(`[${this.prefix}] ${message}`, ...args);
    }
    info(message, ...args) {
        this.logger.info(`[${this.prefix}] ${message}`, ...args);
    }
    warn(message, ...args) {
        this.logger.warn(`[${this.prefix}] ${message}`, ...args);
    }
    error(message, ...args) {
        this.logger.error(`[${this.prefix}] ${message}`, ...args);
    }
}
exports.PrefixedLogger = PrefixedLogger;
/**
 * Log4js LoggerService 实现
 */
class Log4jsLoggerService {
    getLogger(name) {
        const log4jsLogger = log4js_1.default.getLogger(name);
        return new Log4jsLoggerAdapter(log4jsLogger);
    }
}
// 配置全局 LoggerService
scorpio_ai_1.GlobalLoggerService.setLoggerService(new Log4jsLoggerService());
/**
 * LoggerService - 日志服务类（向后兼容的静态方法）
 */
class LoggerService {
    /**
     * 获取 logger 实例
     * @param name logger 名称
     * @returns logger 实例
     */
    static getLogger(name) {
        return log4js_1.default.getLogger(name);
    }
}
exports.LoggerService = LoggerService;
