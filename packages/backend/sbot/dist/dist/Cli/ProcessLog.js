"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setProcessExitReason = setProcessExitReason;
exports.initializeProcessLog = initializeProcessLog;
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
let initialized = false;
let exitReason;
let ownsState = false;
let heartbeatTimer;
function getPaths() {
    const configDir = path_1.default.join(os_1.default.homedir(), process.env.NODE_ENV === "development" ? ".sbot-dev" : ".sbot");
    const logsDir = path_1.default.join(configDir, "logs");
    fs_1.default.mkdirSync(logsDir, { recursive: true });
    return {
        log: path_1.default.join(logsDir, "process.log"),
        state: path_1.default.join(logsDir, "process-state.json"),
    };
}
function append(level, message) {
    try {
        fs_1.default.appendFileSync(getPaths().log, `[${new Date().toISOString()}][${level}] ${message}\n`, "utf8");
    }
    catch {
        // 进程日志失败不能影响 sbot 本身。
    }
}
function readState() {
    try {
        return JSON.parse(fs_1.default.readFileSync(getPaths().state, "utf8"));
    }
    catch {
        return undefined;
    }
}
function writeState(state) {
    try {
        const statePath = getPaths().state;
        const tempPath = `${statePath}.${process.pid}.tmp`;
        fs_1.default.writeFileSync(tempPath, JSON.stringify(state, null, 2), "utf8");
        try {
            fs_1.default.renameSync(tempPath, statePath);
        }
        catch {
            fs_1.default.rmSync(statePath, { force: true });
            fs_1.default.renameSync(tempPath, statePath);
        }
    }
    catch {
        // 状态文件失败不能影响 sbot 本身。
    }
}
function processExists(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error?.code === "EPERM";
    }
}
function setProcessExitReason(name, expected) {
    if (exitReason && (!exitReason.expected || expected))
        return;
    exitReason = { name, expected };
}
function initializeProcessLog() {
    if (initialized)
        return;
    initialized = true;
    const statePath = getPaths().state;
    const previousStateExists = fs_1.default.existsSync(statePath);
    const previous = readState();
    if (previous?.status === "running") {
        if (processExists(previous.pid)) {
            append("ERROR", `sbot 启动时检测到已有运行实例 pid=${previous.pid} startedAt=${previous.startedAt}`);
        }
        else {
            append("ERROR", `sbot 上次异常退出 pid=${previous.pid} startedAt=${previous.startedAt} lastHeartbeat=${previous.lastHeartbeat} detectedAt=${new Date().toISOString()}`);
            ownsState = true;
        }
    }
    else if (previousStateExists && !previous) {
        append("ERROR", `sbot 上次异常退出 reason=invalid_state detectedAt=${new Date().toISOString()}`);
        ownsState = true;
    }
    else {
        ownsState = true;
    }
    const startedAt = new Date().toISOString();
    const state = {
        status: "running",
        pid: process.pid,
        startedAt,
        lastHeartbeat: startedAt,
    };
    if (ownsState)
        writeState(state);
    append("INFO", `sbot 启动 pid=${process.pid}`);
    heartbeatTimer = setInterval(() => {
        if (!ownsState)
            return;
        state.lastHeartbeat = new Date().toISOString();
        writeState(state);
    }, 60_000);
    heartbeatTimer.unref();
    process.once("exit", code => {
        if (heartbeatTimer)
            clearInterval(heartbeatTimer);
        const expected = exitReason?.expected ?? code === 0;
        const reason = exitReason?.name ?? (code === 0 ? "normal_exit" : "unexpected_exit");
        if (ownsState) {
            const closedAt = new Date().toISOString();
            writeState({
                ...state,
                status: "closed",
                lastHeartbeat: closedAt,
                closedAt,
                reason,
            });
        }
        append(expected ? "INFO" : "ERROR", `sbot ${expected ? "正常退出" : "异常退出"} reason=${reason} pid=${process.pid} code=${code}`);
    });
}
