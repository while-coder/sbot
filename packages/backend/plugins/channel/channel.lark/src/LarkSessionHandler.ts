import { LarkChatProvider } from "./LarkChatProvider";
import { LarkChatType, LarkReceiveIdType, LarkService } from "./LarkService";
import {
  ChannelSessionHandler, SessionService,
  GlobalLoggerService, AgentCancelledError,
  type ChannelMessageArgs, type ChatMessage, type MessageType, type MessageContent,
  formatError,
} from "channel.base";

const getLogger = () => GlobalLoggerService.getLogger('LarkSessionHandler.ts');

const ACTION_ABORT = 'Abort';

const EL_ABORT_BTN = 'abortBtn';
const EL_THINKING = 'thinking';

export interface LarkMessageArgs extends ChannelMessageArgs {
  event_id: string;
  chat_type: LarkChatType;
  root_id: string;
  message_id: string;
  message_type?: string;
  mentionBot?: boolean;
  userOpenId?: string;
}

export interface LarkActionArgs {
  event_id: string;
  sessionId: string;
  userOpenId?: string;
  code: string;
  data: any;
  extraInfo?: string;
}

export class LarkSessionHandler extends ChannelSessionHandler<LarkChatProvider> {
  constructor(session: SessionService, private larkService: LarkService) {
    super(session);
  }

  async onProcessStart(query: MessageContent, args: ChannelMessageArgs, _messageType: MessageType): Promise<void> {
    const { sessionId, message_id } = args as LarkMessageArgs;
    if (!message_id) {
      this.provider = await new LarkChatProvider(this.larkService).initChat(LarkReceiveIdType.ChatId, sessionId);
    } else {
      this.provider = await new LarkChatProvider(this.larkService).initReplay(message_id);
    }
    this.sendThinkingPlaceholder();
    this.sendAbortButton();
  }

  protected sendThinkingPlaceholder(): void {
    this.provider?.insertElement(undefined, {
      tag: "markdown",
      element_id: EL_THINKING,
      content: "Thinking...",
      text_align: "left",
      text_size: "normal",
    });
  }
  protected clearThinkingPlaceholder(): void {
    this.provider?.deleteElement(EL_THINKING);
  }
  protected sendAbortButton(): void {
    this.provider?.insertElement(undefined, {
      tag: "button",
      text: { tag: "plain_text", content: "■ 中断" },
      type: "error",
      width: "default",
      size: "small",
      confirm: {
        title: { tag: "plain_text", content: "确认中断" },
        text: { tag: "plain_text", content: "确定要中断当前任务吗？" },
      },
      behaviors: [{ type: "callback", value: { code: ACTION_ABORT } }],
      element_id: EL_ABORT_BTN,
    });
  }
  protected clearAbortButton(): void {
    this.provider?.deleteElement(EL_ABORT_BTN);
  }

  async onProcessEnd(_query: MessageContent, _args: any, _messageType: MessageType, error?: any): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 1000));
    if (this.provider) this.provider.isFinalMessage = true;
    this.clearThinkingPlaceholder()
    this.clearAbortButton();
    if (error && this.provider) {
      if (error instanceof AgentCancelledError || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        this.provider.setMessage('已中断');
      } else {
        this.provider.setMessage(`Error generating reply: ${formatError(error)}`);
      }
    }
  }

  async onStreamMessage(message: ChatMessage, _args: ChannelMessageArgs): Promise<void> {
    this.clearThinkingPlaceholder();
    this.provider?.setStreamMessage(message);
  }

  async onChatMessage(message: ChatMessage, args: ChannelMessageArgs): Promise<void> {
    this.clearThinkingPlaceholder();
    this.provider?.resetStreamMessage();
    this.provider?.addAIMessage(message);
    await this.sendInlineImages(message, args);
  }

  private async sendInlineImages(message: ChatMessage, args: ChannelMessageArgs): Promise<void> {
    if (!Array.isArray(message.content)) return;
    const { sessionId } = args;
    for (const part of message.content) {
      if (part.type === 'inlineData' && part.inlineData?.data) {
        try {
          const ext = (part.inlineData.mimeType ?? 'image/png').split('/')[1] || 'png';
          const buf = Buffer.from(part.inlineData.data, 'base64');
          await this.larkService.sendFileMessage(LarkReceiveIdType.ChatId, sessionId, buf, `image_${Date.now()}.${ext}`);
        } catch (e: any) {
          getLogger()?.error(`Failed to send inline image: ${e.message}`);
        }
      }
    }
  }

  async onTriggerAction({ code }: LarkActionArgs): Promise<void> {
    if (code === ACTION_ABORT) {
      this.abort();
      return;
    }
    getLogger()?.warn(`Unhandled card action: ${code}`);
  }
}
