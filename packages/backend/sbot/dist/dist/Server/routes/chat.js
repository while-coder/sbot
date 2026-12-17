"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.chatRoutes = exports.ChatRoutes = void 0;
const scorpio_ai_1 = require("scorpio.ai");
const SessionManager_1 = require("../../Session/SessionManager");
const BuiltInCommands_1 = require("../../Session/BuiltInCommands");
class ChatRoutes {
    register(app, _ctx) {
        app.get('/api/session-status', async (req, res) => {
            const { profileId } = req.query;
            if (!profileId) {
                res.status(400).json({ error: 'profileId is required' });
                return;
            }
            const info = await SessionManager_1.sessionManager.getWebSessionStatus(profileId);
            if (!info) {
                res.json(null);
                return;
            }
            res.json(info);
        });
        // 可用斜杠命令列表（供前端输入框自动补全菜单使用）
        app.get('/api/commands', async (_req, res) => {
            const commands = (0, BuiltInCommands_1.getBuiltInCommands)()
                .map((cmd) => (0, scorpio_ai_1.getCommandMetadata)(Object.getPrototypeOf(cmd)))
                .filter((meta) => !!meta)
                .map((meta) => ({
                name: meta.name,
                description: meta.description,
                args: meta.args.map((a) => ({
                    name: a.name,
                    description: a.description,
                    required: a.required,
                })),
            }));
            res.json({ data: commands });
        });
    }
}
exports.ChatRoutes = ChatRoutes;
exports.chatRoutes = new ChatRoutes();
