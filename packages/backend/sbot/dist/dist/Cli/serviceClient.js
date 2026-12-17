"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isServiceRunning = isServiceRunning;
exports.shutdownService = shutdownService;
exports.delay = delay;
const http_1 = __importDefault(require("http"));
/** 检测本地 sbot 服务是否在指定端口运行 */
function isServiceRunning(port) {
    return new Promise(resolve => {
        const req = http_1.default.get(`http://localhost:${port}/`, () => resolve(true));
        req.on('error', () => resolve(false));
        req.setTimeout(2000, () => { req.destroy(); resolve(false); });
    });
}
/** 请求本地 sbot 服务关闭，返回是否成功（服务端收到请求即返回，实际排空退出在后台进行） */
function shutdownService(port) {
    return new Promise(resolve => {
        const req = http_1.default.request(`http://localhost:${port}/api/shutdown`, {
            method: 'POST',
            headers: { 'X-Sbot-Shutdown-Source': 'cli' },
        }, (res) => {
            resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.end();
    });
}
function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
