"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CodexAppServer = void 0;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = __importDefault(require("node:path"));
const node_readline_1 = require("node:readline");
const node_stream_1 = require("node:stream");
function codexExecutable() {
    const windows = process.platform === "win32";
    const name = windows ? "codex.exe" : "codex";
    const directories = (process.env.PATH ?? "").split(node_path_1.default.delimiter).filter(dir => node_path_1.default.isAbsolute(dir));
    const onPath = directories.map(dir => node_path_1.default.join(dir, name)).find(node_fs_1.existsSync);
    if (onPath)
        return onPath;
    const installed = [
        process.env.CODEX_INSTALL_DIR,
        windows
            ? (process.env.LOCALAPPDATA && node_path_1.default.join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"))
            : node_path_1.default.join((0, node_os_1.homedir)(), ".local", "bin"),
    ].find(dir => dir && node_path_1.default.isAbsolute(dir) && (0, node_fs_1.existsSync)(node_path_1.default.join(dir, name)));
    if (installed)
        return node_path_1.default.join(installed, name);
    if (windows) {
        // npm adds a .cmd shim. Find its native binary so the host never has to invoke a shell.
        const architecture = process.arch === "arm64" ? "arm64" : "x64";
        const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
        for (const dir of directories) {
            const npm = node_path_1.default.join(dir, "node_modules", "@openai", "codex");
            const candidates = [
                node_path_1.default.join(npm, "node_modules", "@openai", `codex-win32-${architecture}`, "vendor", triple, "bin", name),
                node_path_1.default.join(dir, "node_modules", "@openai", `codex-win32-${architecture}`, "vendor", triple, "bin", name),
                node_path_1.default.join(npm, "vendor", triple, "codex", name),
            ];
            const exe = candidates.find(node_fs_1.existsSync);
            if (exe)
                return exe;
        }
    }
    throw new Error("Codex CLI executable not found. Install Codex CLI on the sbot host and add it to PATH.");
}
class CodexAppServer {
    child;
    events = new node_stream_1.PassThrough({ objectMode: true });
    disconnected = new AbortController();
    signal = this.disconnected.signal;
    pending = new Map();
    exited;
    sequence = 0;
    stderr = "";
    failure;
    closing = false;
    closed = false;
    constructor(cwd, executable = codexExecutable(), args = ["app-server", "--listen", "stdio://"]) {
        this.child = (0, node_child_process_1.spawn)(executable, args, { cwd, stdio: "pipe", windowsHide: true });
        this.events.on("error", () => { });
        this.child.stderr.setEncoding("utf8").on("data", (chunk) => {
            this.stderr = (this.stderr + chunk).slice(-4_000);
        });
        this.child.on("error", error => this.fail(new Error(`Could not start Codex CLI: ${error.message}`)));
        this.child.stdin.on("error", error => {
            if (!this.closing)
                this.fail(error);
        });
        this.exited = new Promise(resolve => this.child.once("close", (code, signal) => {
            this.closed = true;
            if (!this.closing) {
                const details = this.stderr.trim();
                this.fail(new Error(`Codex App Server exited (${signal ?? code ?? "unknown"})${details ? `: ${details}` : ""}`));
            }
            resolve();
        }));
        const reader = (0, node_readline_1.createInterface)({ input: this.child.stdout, crlfDelay: Infinity });
        reader.on("line", line => this.receive(line));
        reader.on("error", error => this.fail(error));
    }
    async initialize() {
        await this.request("initialize", {
            clientInfo: { name: "sbot", title: "sbot", version: "1.0.0" },
            capabilities: null,
        });
        this.write({ method: "initialized" });
    }
    async request(method, params, timeoutMs = 30_000) {
        const id = ++this.sequence;
        const timer = setTimeout(() => {
            this.pending.get(id)?.reject(new Error(`Codex App Server did not respond to ${method}`));
        }, timeoutMs);
        try {
            return await new Promise((resolve, reject) => {
                this.pending.set(id, { resolve, reject });
                this.write({ id, method, params });
            });
        }
        finally {
            clearTimeout(timer);
            this.pending.delete(id);
        }
    }
    respond(id, result) {
        this.write({ id, result });
    }
    rejectRequest(id, method) {
        this.write({ id, error: { code: -32601, message: `sbot does not handle Codex request ${method}` } });
    }
    async *notifications() {
        for await (const event of this.events)
            yield event;
    }
    async close() {
        if (this.closed)
            return;
        if (!this.closing) {
            this.closing = true;
            this.fail(new Error("Codex App Server connection closed"));
            this.child.stdin.end();
        }
        const timer = setTimeout(() => this.child.kill("SIGKILL"), 1_500);
        try {
            await this.exited;
        }
        finally {
            clearTimeout(timer);
        }
    }
    write(message) {
        if (this.failure)
            throw this.failure;
        this.child.stdin.write(JSON.stringify(message) + "\n");
    }
    fail(error) {
        if (this.failure)
            return;
        this.failure = error;
        this.disconnected.abort(error);
        for (const request of this.pending.values())
            request.reject(error);
        this.events.destroy(error);
    }
    receive(line) {
        if (!line.trim() || this.failure)
            return;
        let value;
        try {
            value = JSON.parse(line);
        }
        catch {
            this.fail(new Error("Codex App Server returned invalid JSON"));
            return;
        }
        if (!value || typeof value !== "object")
            return;
        if (typeof value.method === "string") {
            this.events.write({ id: value.id, method: value.method, params: value.params ?? {} });
            return;
        }
        const request = this.pending.get(value.id);
        if (value.error)
            request?.reject(new Error(value.error.message || "Codex App Server request failed"));
        else
            request?.resolve(value.result ?? {});
    }
}
exports.CodexAppServer = CodexAppServer;
