"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TimerExecutor = void 0;
class TimerExecutor {
    opts;
    timers = new Map();
    running = new Set();
    constructor(opts) {
        this.opts = opts;
    }
    set(id, handle) {
        this.cancel(id);
        this.timers.set(id, handle);
    }
    get(id) {
        return this.timers.get(id);
    }
    cancel(id) {
        const handle = this.timers.get(id);
        if (handle) {
            this.opts.stop(handle);
            this.timers.delete(id);
        }
    }
    stopAll() {
        for (const handle of this.timers.values()) {
            this.opts.stop(handle);
        }
        this.timers.clear();
    }
    has(id) {
        return this.timers.has(id);
    }
    isRunning(id) {
        return this.running.has(id);
    }
    get size() {
        return this.timers.size;
    }
    async execute(id, fn) {
        if (this.opts.concurrencyGuard && this.running.has(id)) {
            return false;
        }
        this.running.add(id);
        try {
            await fn();
            return true;
        }
        finally {
            this.running.delete(id);
        }
    }
}
exports.TimerExecutor = TimerExecutor;
