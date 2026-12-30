import type { Application, Request, Response } from 'express';
import multer from 'multer';
import { canAccessLocalFeishu } from '../../Feishu/FeishuAccess';
import { FeishuError, feishuUserService, feishuPath, validateFeishuConfigOrigin } from 'channel.lark';
import { channelFileLimit } from '../../Channel/ChannelFiles';

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: channelFileLimit, files: 1, fields: 3, fieldSize: 256 },
    defParamCharset: 'utf8',
}).single('file');

function handle(fn: (req: Request, res: Response) => unknown) {
    return async (req: Request, res: Response) => {
        res.set('Cache-Control', 'no-store');
        // The generic API logger records bodies, which can contain app credentials and messages.
        try {
            if (!canAccessLocalFeishu(req) || req.get('X-Requested-With') !== 'sbot-admin') {
                throw new FeishuError('Open Feishu settings in the local sbot admin UI', 403);
            }
            if (req.method !== 'GET') validateFeishuConfigOrigin(req.get('Origin'));
            res.json({ success: true, data: await fn(req, res) ?? null });
        } catch (error) {
            const known = error instanceof FeishuError;
            res.status(known ? error.status : 500).json({
                success: false,
                message: known ? error.message : 'Feishu request failed',
            });
        }
    };
}

function destination(body: Request['body']) {
    const { receiveId, receiveType } = body ?? {};
    if (typeof receiveId !== 'string' ||
        !((receiveType === 'chat_id' && /^oc_[\w-]{1,128}$/.test(receiveId)) ||
          (receiveType === 'open_id' && /^ou_[\w-]{1,128}$/.test(receiveId)))) {
        throw new FeishuError('Enter a Feishu chat ID (oc_) or user open ID (ou_) that matches the recipient type');
    }
    return { id: receiveId, type: receiveType as 'chat_id' | 'open_id' };
}

export function registerFeishuRoutes(app: Application, service = feishuUserService) {
    app.get(feishuPath, handle(() => service.status()));
    app.put(feishuPath, handle((req) => {
        const { appId, appSecret } = req.body ?? {};
        if (typeof appId !== 'string' || !/^cli_[a-z0-9]{1,124}$/i.test(appId.trim()) ||
            (appSecret !== undefined && (typeof appSecret !== 'string' || appSecret.length > 256))) {
            throw new FeishuError('Enter a valid Feishu App ID and App Secret');
        }
        validateFeishuConfigOrigin(req.get('Origin'));
        return service.configure(appId.trim(), appSecret?.trim());
    }));
    app.put(`${feishuPath}/permissions`, handle((req) => {
        validateFeishuConfigOrigin(req.get('Origin'));
        return service.applyPermissions(req.body?.appId, req.body?.features);
    }));
    app.post(`${feishuPath}/authorize`, handle(() => service.begin()));
    app.delete(`${feishuPath}/authorize`, handle(() => service.cancelAuthorization()));
    app.delete(`${feishuPath}/account`, handle(() => service.disconnect()));
    app.delete(feishuPath, handle(() => service.clear()));

    app.post(`${feishuPath}/messages`, handle((req) => {
        const { sender, text } = req.body ?? {};
        if (typeof sender !== 'string' || typeof text !== 'string' || !text.trim() ||
            Buffer.byteLength(text, 'utf8') > 20 * 1024) throw new FeishuError('Enter a message up to 20 KB');
        return service.send(sender, destination(req.body), { text });
    }));

    app.post(`${feishuPath}/files`, handle(async (req, res) => {
        const bound = service.bindChat();
        if (!bound || !(bound.enabled.app.includes('file') || bound.enabled.user.includes('file'))) {
            throw new FeishuError('File sending is disabled', 403);
        }
        await new Promise<void>((resolve, reject) => {
            upload(req, res, (error: unknown) => {
                if (!error) resolve();
                else if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
                    reject(new FeishuError('Feishu files must be no larger than 30 MB', 413));
                } else reject(new FeishuError('Invalid Feishu file upload'));
            });
        });
        const sender = req.body?.sender;
        if (typeof sender !== 'string' || !req.file?.size) throw new FeishuError('Select a non-empty file');
        return service.send(sender, destination(req.body), { file: req.file });
    }));
}
