import type { IncomingMessage } from 'node:http';

// Local credentials must not be implicitly shared with LAN or cross-site clients.
export function canAccessLocalFeishu(req: IncomingMessage) {
    const peer = req.socket.remoteAddress;
    if (peer !== '::1' && peer !== '127.0.0.1' && peer !== '::ffff:127.0.0.1') return false;
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '')) return false;
    const origin = req.headers.origin;
    if (!origin) return !req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin';
    if (process.env.SBOT_DESKTOP === '1' && ['http://tauri.localhost', 'tauri://localhost'].includes(origin)) return true;
    if (origin === 'http://' + req.headers.host || origin === 'https://' + req.headers.host) return true;
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)
        && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin'
            || (process.env.NODE_ENV === 'development' && origin === 'http://localhost:1520'));
}
