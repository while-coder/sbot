"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.enableAutoStart = enableAutoStart;
exports.disableAutoStart = disableAutoStart;
exports.isAutoStartEnabled = isAutoStartEnabled;
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const child_process_1 = require("child_process");
const APP_NAME = "sbot";
// ─── Windows: Startup 文件夹 + .vbs 静默启动 ──────────────────────
function getWindowsStartupPath() {
    const appData = process.env.APPDATA || path_1.default.join(os_1.default.homedir(), "AppData", "Roaming");
    return path_1.default.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${APP_NAME}.vbs`);
}
function enableWindows() {
    const nodePath = process.execPath;
    const sbotBin = require.resolve("@qingfeng346/sbot");
    // 使用 VBScript 静默启动，不弹出命令行窗口
    const vbs = `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run """${nodePath}"" ""${sbotBin}""", 0, False\r\n`;
    const vbsPath = getWindowsStartupPath();
    // 清理旧的注册表条目（如果存在）
    try {
        (0, child_process_1.execFileSync)("reg", ["delete", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", APP_NAME, "/f"], { stdio: "pipe", windowsHide: true });
    }
    catch { /* ignore */ }
    fs_1.default.writeFileSync(vbsPath, vbs, "utf-8");
}
function disableWindows() {
    const vbsPath = getWindowsStartupPath();
    if (fs_1.default.existsSync(vbsPath))
        fs_1.default.unlinkSync(vbsPath);
    // 也清理旧的注册表条目
    try {
        (0, child_process_1.execFileSync)("reg", ["delete", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", APP_NAME, "/f"], { stdio: "pipe", windowsHide: true });
    }
    catch { /* ignore */ }
}
function isEnabledWindows() {
    return fs_1.default.existsSync(getWindowsStartupPath());
}
// ─── macOS: LaunchAgent plist ──────────────────────────────────────
function getLaunchAgentPath() {
    return path_1.default.join(os_1.default.homedir(), "Library", "LaunchAgents", `com.${APP_NAME}.plist`);
}
function enableMacOS() {
    const plistPath = getLaunchAgentPath();
    const nodePath = process.execPath;
    const sbotBin = require.resolve("@qingfeng346/sbot");
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.${APP_NAME}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${nodePath}</string>
        <string>${sbotBin}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>StandardOutPath</key>
    <string>${path_1.default.join(os_1.default.homedir(), `.${APP_NAME}`, "stdout.log")}</string>
    <key>StandardErrorPath</key>
    <string>${path_1.default.join(os_1.default.homedir(), `.${APP_NAME}`, "stderr.log")}</string>
</dict>
</plist>`;
    fs_1.default.mkdirSync(path_1.default.dirname(plistPath), { recursive: true });
    fs_1.default.writeFileSync(plistPath, plist, "utf-8");
    (0, child_process_1.execSync)(`launchctl load -w "${plistPath}"`, { stdio: "pipe", windowsHide: true });
}
function disableMacOS() {
    const plistPath = getLaunchAgentPath();
    if (fs_1.default.existsSync(plistPath)) {
        try {
            (0, child_process_1.execSync)(`launchctl unload -w "${plistPath}"`, { stdio: "pipe", windowsHide: true });
        }
        catch { /* ignore */ }
        fs_1.default.unlinkSync(plistPath);
    }
}
function isEnabledMacOS() {
    return fs_1.default.existsSync(getLaunchAgentPath());
}
// ─── Linux: systemd user service ──────────────────────────────────
function getSystemdServicePath() {
    return path_1.default.join(os_1.default.homedir(), ".config", "systemd", "user", `${APP_NAME}.service`);
}
function enableLinux() {
    const servicePath = getSystemdServicePath();
    const nodePath = process.execPath;
    const sbotBin = require.resolve("@qingfeng346/sbot");
    const unit = `[Unit]
Description=sbot - AI agent server
After=network.target

[Service]
Type=simple
ExecStart=${nodePath} ${sbotBin}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
    fs_1.default.mkdirSync(path_1.default.dirname(servicePath), { recursive: true });
    fs_1.default.writeFileSync(servicePath, unit, "utf-8");
    (0, child_process_1.execSync)("systemctl --user daemon-reload", { stdio: "pipe", windowsHide: true });
    (0, child_process_1.execSync)(`systemctl --user enable ${APP_NAME}.service`, { stdio: "pipe", windowsHide: true });
}
function disableLinux() {
    const servicePath = getSystemdServicePath();
    try {
        (0, child_process_1.execSync)(`systemctl --user disable ${APP_NAME}.service`, { stdio: "pipe", windowsHide: true });
    }
    catch { /* ignore */ }
    if (fs_1.default.existsSync(servicePath)) {
        fs_1.default.unlinkSync(servicePath);
    }
    try {
        (0, child_process_1.execSync)("systemctl --user daemon-reload", { stdio: "pipe", windowsHide: true });
    }
    catch { /* ignore */ }
}
function isEnabledLinux() {
    try {
        const out = (0, child_process_1.execSync)(`systemctl --user is-enabled ${APP_NAME}.service`, { stdio: "pipe", windowsHide: true }).toString().trim();
        return out === "enabled";
    }
    catch {
        return false;
    }
}
// ─── 统一接口 ─────────────────────────────────────────────────────
function enableAutoStart() {
    const platform = process.platform;
    if (platform === "win32")
        enableWindows();
    else if (platform === "darwin")
        enableMacOS();
    else if (platform === "linux")
        enableLinux();
    else
        throw new Error(`Unsupported platform: ${platform}`);
}
function disableAutoStart() {
    const platform = process.platform;
    if (platform === "win32")
        disableWindows();
    else if (platform === "darwin")
        disableMacOS();
    else if (platform === "linux")
        disableLinux();
    else
        throw new Error(`Unsupported platform: ${platform}`);
}
function isAutoStartEnabled() {
    const platform = process.platform;
    if (platform === "win32")
        return isEnabledWindows();
    if (platform === "darwin")
        return isEnabledMacOS();
    if (platform === "linux")
        return isEnabledLinux();
    return false;
}
