import express from 'express';
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Socket } from 'node:net';

const derive = promisify(scrypt);
const secret = () => randomBytes(32).toString('hex');
const privateIp = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
type Settings = { enabled: boolean; port: number; salt?: string; hash?: string };

export class DesktopRemote {
    private settings: Settings = { enabled: false, port: 5500 };
    private listener?: http.Server;
    private sockets = new Set<Socket>();
    private sessions = new Map<string, string>();
    private attempts = new Map<string, number[]>();
    private busy = false;
    private verifying = 0;
    private stopping = false;
    private error = '';

    constructor(private file: string, private local: http.Server) {}

    async restore() {
        this.busy = true;
        try {
            const saved = JSON.parse(readFileSync(this.file, 'utf8'));
            if (!Number.isInteger(saved.port) || saved.port < 1 || saved.port > 65535 ||
                (saved.enabled && (!saved.salt || !saved.hash))) throw Error('远程连接配置无效');
            this.settings = saved;
            if (saved.enabled) {
                const server = await this.listen(saved.port);
                if (this.stopping) server.close();
                else this.listener = server;
            }
        } catch (e: any) {
            if (e.code !== 'ENOENT') this.error = e.message;
        } finally { this.busy = false; }
    }

    private status() {
        const addresses = Object.values(networkInterfaces()).flat()
            .filter(a => a && !a.internal && a.family === 'IPv4' && privateIp(a.address))
            .map(a => a!.address);
        return { enabled: !!this.listener, port: this.settings.port, addresses,
            hasPassword: !!this.settings.hash, error: this.error };
    }

    register(app: express.Express) {
        const origins = ['http://tauri.localhost', 'tauri://localhost'];
        if (process.env.NODE_ENV === 'development') origins.push('http://localhost:1520');
        const router = express.Router();
        router.use((req, res, next) => {
            const address = this.local.address();
            if (!address || typeof address === 'string' || req.socket.localPort !== address.port ||
                req.headers.host !== '127.0.0.1:' + address.port ||
                !origins.includes(req.get('Origin') || '')) {
                res.sendStatus(403);
                return;
            }
            next();
        });
        router.get('/', (_, res) => res.json(this.status()));
        router.put('/', async (req, res) => {
            if (this.busy) return void res.status(409).json({ success: false, message: '正在保存' });
            this.busy = true;
            try {
                await this.save(req.body);
                res.json(this.status());
            } catch (e: any) {
                res.status(400).json({ success: false, message: e.code === 'EADDRINUSE' ? '端口已被占用' : e.message });
            } finally { this.busy = false; }
        });
        app.use('/desktop/remote', router);
    }

    private async save({ enabled, port, password = '' }: any) {
        if (typeof enabled !== 'boolean' || !Number.isInteger(port) || port < 1 || port > 65535)
            throw Error('请输入 1–65535 之间的端口');
        const next = { ...this.settings, enabled, port };
        if (password || (enabled && !next.hash)) {
            if (typeof password !== 'string' || password.trim().length < 8 || password.length > 128)
                throw Error('密码长度应为 8–128 位');
            next.salt = secret();
            next.hash = ((await derive(password, next.salt, 32)) as Buffer).toString('hex');
        }
        const candidate = enabled && (!this.listener || port !== this.settings.port)
            ? await this.listen(port) : undefined;
        try {
            if (this.stopping) throw Error('服务正在关闭');
            writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
            renameSync(this.file + '.tmp', this.file);
        } catch (e) { candidate?.close(); throw e; }
        if (!enabled || candidate) {
            this.listener?.close();
            this.listener = candidate;
        }
        this.revoke();
        this.settings = next;
        this.error = '';
    }

    private revoke() {
        this.sessions.clear();
        for (const socket of this.sockets) socket.destroy();
    }

    close() {
        this.stopping = true;
        this.listener?.close();
        this.listener = undefined;
        this.revoke();
    }

    private async login(req: express.Request, res: express.Response) {
        const ip = req.socket.remoteAddress!;
        const now = Date.now();
        const attempts = (this.attempts.get(ip) || []).filter(t => now - t < 60000);
        if (attempts.length >= 6) return void res.sendStatus(429);
        this.attempts.set(ip, [...attempts, now]);
        const settings = this.settings;
        const { password } = req.body ?? {};
        if (typeof password === 'string' && password.length <= 128 && settings.hash && settings.salt) {
            if (this.verifying >= 4) return void res.sendStatus(429);
            this.verifying++;
            try {
                const hash = await derive(password, settings.salt, 32) as Buffer;
                if (settings !== this.settings || this.stopping || !timingSafeEqual(hash, Buffer.from(settings.hash, 'hex')))
                    return void res.sendStatus(401);
            } finally { this.verifying--; }
        } else return void res.sendStatus(401);
        this.attempts.delete(ip);
        const token = secret(), media = secret();
        if (this.sessions.size >= 128) this.sessions.delete(this.sessions.keys().next().value!);
        this.sessions.set(token, media);
        res.set('Cache-Control', 'no-store').json({ token, media });
    }

    private async listen(port: number) {
        const remote = express();
        remote.use((req, res, next) => {
            res.set('Access-Control-Allow-Origin', '*');
            res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
            res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
            if (req.method === 'OPTIONS') return void res.sendStatus(204);
            next();
        });
        remote.post('/desktop/login', express.json({ limit: '2kb' }), (req, res, next) => {
            this.login(req, res).catch(next);
        });
        remote.use((req, res) => {
            const media = /^\/media\/([a-f0-9]{64})(\/assets\/[^?]*|\/api\/fs\/entry\/raw)(\?.*)?$/.exec(req.url);
            if (req.method === 'GET' && media && Array.from(this.sessions.values()).includes(media[1])) {
                req.url = media[2] + (media[3] || '');
                req.originalUrl = req.url;
                res.set('Referrer-Policy', 'no-referrer');
            } else if (!this.sessions.has(req.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] ?? '')) {
                return void res.status(401).json({ desktop: true, message: '请输入 Desktop 访问密码' });
            }
            delete req.headers.authorization;
            res.set('Cache-Control', 'no-store');
            this.local.emit('request', req, res);
        });
        const server = http.createServer(remote);
        server.on('connection', socket => {
            if (server !== this.listener || !privateIp(socket.remoteAddress || '') ||
                !privateIp(socket.localAddress || '')) return socket.destroy();
            this.sockets.add(socket);
            socket.once('close', () => this.sockets.delete(socket));
        });
        server.on('upgrade', (req, socket, head) => {
            const token = req.headers['sec-websocket-protocol']?.match(/^sbot\.([a-f0-9]{64})$/)?.[1];
            if (!token || !this.sessions.has(token) || !['/ws/chat', '/ws/pty'].includes(req.url || ''))
                return socket.destroy();
            this.local.emit('upgrade', req, socket, head);
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, '0.0.0.0', resolve);
        });
        return server;
    }
}
