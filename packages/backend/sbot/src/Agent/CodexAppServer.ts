import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

type JsonObject = Record<string, any>;

interface CodexModel {
    model: string;
    displayName: string;
    isDefault: boolean;
}

interface PendingRequest {
    resolve(result: JsonObject): void;
    reject(error: Error): void;
}

export interface CodexEvent {
    id?: number | string;
    method: string;
    params: JsonObject;
}

function codexExecutable(): string {
    const windows = process.platform === "win32";
    const name = windows ? "codex.exe" : "codex";
    const directories = (process.env.PATH ?? "").split(path.delimiter).filter(dir => path.isAbsolute(dir));
    const onPath = directories.map(dir => path.join(dir, name)).find(existsSync);
    if (onPath) return onPath;
    const installed = [
        process.env.CODEX_INSTALL_DIR,
        windows
            ? (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"))
            : path.join(homedir(), ".local", "bin"),
    ].find(dir => dir && path.isAbsolute(dir) && existsSync(path.join(dir, name)));
    if (installed) return path.join(installed, name);
    if (windows) {
        // npm adds a .cmd shim. Find its native binary so the host never has to invoke a shell.
        const architecture = process.arch === "arm64" ? "arm64" : "x64";
        const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
        for (const dir of directories) {
            const npm = path.join(dir, "node_modules", "@openai", "codex");
            const candidates = [
                path.join(npm, "node_modules", "@openai", `codex-win32-${architecture}`, "vendor", triple, "bin", name),
                path.join(dir, "node_modules", "@openai", `codex-win32-${architecture}`, "vendor", triple, "bin", name),
                path.join(npm, "vendor", triple, "codex", name),
            ];
            const exe = candidates.find(existsSync);
            if (exe) return exe;
        }
    }
    throw new Error("Codex CLI executable not found. Install Codex CLI on the sbot host and add it to PATH.");
}

export class CodexAppServer {
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly events = new PassThrough({ objectMode: true });
    private readonly disconnected = new AbortController();
    readonly signal = this.disconnected.signal;
    private readonly pending = new Map<number, PendingRequest>();
    private readonly exited: Promise<void>;
    private sequence = 0;
    private stderr = "";
    private failure?: Error;
    private closing = false;
    private closed = false;

    constructor(cwd: string, executable = codexExecutable(), args = [
        "app-server", "--listen", "stdio://",
        "-c", "features.default_mode_request_user_input=false",
    ]) {
        this.child = spawn(executable, args, { cwd, stdio: "pipe", windowsHide: true });
        this.events.on("error", () => {});
        this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            this.stderr = (this.stderr + chunk).slice(-4_000);
        });
        this.child.on("error", error => this.fail(new Error(`Could not start Codex CLI: ${error.message}`)));
        this.child.stdin.on("error", error => {
            if (!this.closing) this.fail(error);
        });
        this.exited = new Promise(resolve => this.child.once("close", (code, signal) => {
            this.closed = true;
            if (!this.closing) {
                const details = this.stderr.trim();
                this.fail(new Error(`Codex App Server exited (${signal ?? code ?? "unknown"})${details ? `: ${details}` : ""}`));
            }
            resolve();
        }));
        const reader = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
        reader.on("line", line => this.receive(line));
        reader.on("error", error => this.fail(error));
    }

    async initialize(): Promise<void> {
        await this.request("initialize", {
            clientInfo: { name: "sbot", title: "sbot", version: "1.0.0" },
            capabilities: null,
        });
        this.write({ method: "initialized" });
    }

    async listModels(options: { modelProvider?: string; includeHidden?: boolean } = {}): Promise<CodexModel[]> {
        const models = new Map<string, CodexModel>();
        let cursor: string | undefined;
        do {
            const { data, nextCursor } = await this.request("model/list", { ...options, cursor });
            if (!Array.isArray(data)) throw new Error("Codex App Server returned an invalid model list");
            for (const entry of data) {
                if (typeof entry?.model !== "string" || !entry.model) continue;
                models.set(entry.model, {
                    model: entry.model,
                    displayName: typeof entry.displayName === "string" && entry.displayName ? entry.displayName : entry.model,
                    isDefault: entry.isDefault === true,
                });
            }
            cursor = typeof nextCursor === "string" && nextCursor ? nextCursor : undefined;
        } while (cursor);
        return [...models.values()];
    }

    async request(method: string, params: JsonObject, timeoutMs = 30_000): Promise<JsonObject> {
        const id = ++this.sequence;
        const timer = setTimeout(() => {
            this.pending.get(id)?.reject(new Error(`Codex App Server did not respond to ${method}`));
        }, timeoutMs);
        try {
            return await new Promise<JsonObject>((resolve, reject) => {
                this.pending.set(id, { resolve, reject });
                this.write({ id, method, params });
            });
        } finally {
            clearTimeout(timer);
            this.pending.delete(id);
        }
    }

    respond(id: CodexEvent["id"], result: JsonObject): void {
        this.write({ id, result });
    }

    rejectRequest(id: CodexEvent["id"], method: string): void {
        this.write({ id, error: { code: -32601, message: `sbot does not handle Codex request ${method}` } });
    }

    async *notifications(): AsyncGenerator<CodexEvent> {
        for await (const event of this.events.iterator({ destroyOnReturn: false })) yield event as CodexEvent;
    }

    async close(): Promise<void> {
        if (this.closed) return;
        if (!this.closing) {
            this.closing = true;
            this.fail(new Error("Codex App Server connection closed"));
            this.child.stdin.end();
        }
        const timer = setTimeout(() => this.child.kill("SIGKILL"), 1_500);
        try { await this.exited; } finally { clearTimeout(timer); }
    }

    private write(message: JsonObject): void {
        if (this.failure) throw this.failure;
        this.child.stdin.write(JSON.stringify(message) + "\n");
    }

    private fail(error: Error): void {
        if (this.failure) return;
        this.failure = error;
        this.disconnected.abort(error);
        for (const request of this.pending.values()) request.reject(error);
        this.events.destroy(error);
    }

    private receive(line: string): void {
        if (!line.trim() || this.failure) return;
        let value: JsonObject;
        try { value = JSON.parse(line); } catch {
            this.fail(new Error("Codex App Server returned invalid JSON"));
            return;
        }
        if (!value || typeof value !== "object") return;
        if (typeof value.method === "string") {
            this.events.write({ id: value.id, method: value.method, params: value.params ?? {} });
            return;
        }
        const request = this.pending.get(value.id);
        if (value.error) request?.reject(new Error(value.error.message || "Codex App Server request failed"));
        else request?.resolve(value.result ?? {});
    }
}
