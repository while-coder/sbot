"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebSocketSessionHandler = exports.WebChatEventType = void 0;
require("reflect-metadata");
const scorpio_ai_1 = require("scorpio.ai");
const channel_base_1 = require("channel.base");
const shared_1 = require("@sbot/shared");
const WebService_1 = require("./WebService");
var shared_2 = require("@sbot/shared");
Object.defineProperty(exports, "WebChatEventType", { enumerable: true, get: function () { return shared_2.WebChatEventType; } });
class WebSocketSessionHandler extends channel_base_1.ChannelSessionHandler {
    supportsAsk = true;
    constructor(session) {
        super(session);
    }
    // ── Message lifecycle ──
    async onProcessStart() { }
    async onProcessEnd(_query, _args, _messageType, error) {
        if (error) {
            this.emit(shared_1.WebChatEventType.Error, { message: (0, scorpio_ai_1.formatError)(error) });
        }
        this.emit(shared_1.WebChatEventType.Done, {});
    }
    async onChatMessage(message, _args) {
        const thinkId = message.additional_kwargs?.thinkId;
        const taskId = message.additional_kwargs?.taskId;
        this.emit(shared_1.WebChatEventType.Message, { message, thinkId, taskId, createdAt: Date.now() / 1000 });
    }
    async onStreamMessage(message, _args) {
        this.emit(shared_1.WebChatEventType.Stream, { content: message.content ?? '' });
    }
    // ── Approval / Ask ──
    async enterApproval(approvalId, remainSec, toolCall) {
        const timeoutValue = remainSec > 0
            ? (!toolCall.approvalOnce && this.approvalTimeoutValue === channel_base_1.ToolApproval.Allow ? shared_1.ApprovalTimeoutValue.Allow : shared_1.ApprovalTimeoutValue.Deny)
            : undefined;
        this.emit(shared_1.WebChatEventType.ToolCall, {
            approvalId, toolCallId: toolCall.id, name: toolCall.name, args: toolCall.args,
            remainSec: remainSec > 0 ? remainSec : undefined,
            timeoutValue,
            approvalOnce: toolCall.approvalOnce,
        });
    }
    async exitApproval(approvalId) {
        this.emit(shared_1.WebChatEventType.ApprovalDone, { id: approvalId });
    }
    async enterAsk(askId, remainSec, params) {
        this.emit(shared_1.WebChatEventType.Ask, {
            id: askId, title: params.title, questions: params.questions,
            remainSec: remainSec > 0 ? remainSec : undefined,
        });
    }
    async exitAsk(askId) {
        this.emit(shared_1.WebChatEventType.AskDone, { id: askId });
    }
    // ── Trigger actions from WebSocket client ──
    async onTriggerAction(type, msg) {
        switch (type) {
            case shared_1.WsCommandType.Approval: {
                const statusMap = {
                    allow: channel_base_1.ToolCallStatus.Allow,
                    alwaysArgs: channel_base_1.ToolCallStatus.AlwaysArgs,
                    alwaysTool: channel_base_1.ToolCallStatus.AlwaysTool,
                    deny: channel_base_1.ToolCallStatus.Deny,
                };
                this.resolveApproval(msg.id, statusMap[msg.approval] ?? channel_base_1.ToolCallStatus.Deny);
                break;
            }
            case shared_1.WsCommandType.Ask:
                await this.resolveAsk(msg.id, msg.answers);
                break;
            case shared_1.WsCommandType.Abort:
                this.abort();
                break;
        }
    }
    // ── Emit helpers ──
    emit(type, data) {
        WebService_1.webService.broadcast(JSON.stringify({ profileId: this.session.threadId, type, data }));
    }
}
exports.WebSocketSessionHandler = WebSocketSessionHandler;
