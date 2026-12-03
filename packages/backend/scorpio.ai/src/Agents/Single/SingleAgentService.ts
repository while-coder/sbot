import { StateGraph, START, END } from '../../Graph';
import { type AgentTool } from "scorpio.llm";
import { inject, T_StaticSystemPrompts, T_DynamicSystemPrompts, T_ModelCallTimeout, T_ToolOverflowDir, T_ChannelSessionId, truncate, formatError } from "../../Core";
import { IModelService } from "../../Model";
import { IAgentSaverService, ContentPartType, MessageKind, type MessageContent, type ContentPart } from "scorpio.saver";
import { ConversationCompactor, IConversationCompactor, METADATA_KEY_INPUT_TOKENS } from "../../Conversation";
import { IAgentToolService } from "../../AgentTool";
import { ILoggerService } from "../../Logger";
import { normalizeToMCPResult, truncateMCPToolResult, MCPContentType } from '../../Tools';
import { AgentServiceBase, GraphNodeType, ToolApproval, IAgentCallback, AgentCancelledError, DEFAULT_MAX_HISTORY_TOKENS, ChatMessage, ChatToolCall, MessageRole, type TokenUsage, type OnCreateThinkFn } from "../AgentServiceBase";
import { IAgentPlugin, AgentPluginPromptKind, type AgentPluginContext, type AgentTurn } from "../Plugins";
import { UPDATE_PLAN_PROMPT, updatePlanTool } from '../UpdatePlanTool';
import { contentToString, truncateForLog, normalizeMessageForModel } from "../../Utils/contentUtils";
import { resolveMessageAttachments } from "../../Utils/messageAttachments";
import { v4 as uuidv4 } from "uuid";

export {
    GraphNodeType,
    ToolApproval,
    ChatToolCall,
    ChatMessage,
    MessageRole,
    IAgentCallback,
    AgentCancelledError,
    type TokenUsage,
} from "../AgentServiceBase";

/** 同一轮内并发执行已批准工具的上限，防止免审批工具（如一轮多个 read）瞬间全部涌入。 */
const PARALLEL_TOOL_LIMIT = 5;

/** 轻量信号量：release 时若有等待者直接转交名额（不回加 permits），避免 off-by-one。 */
class Semaphore {
    private permits: number;
    private waiters: Array<() => void> = [];
    constructor(n: number) { this.permits = n; }
    async acquire(): Promise<void> {
        if (this.permits > 0) { this.permits--; return; }
        await new Promise<void>(res => this.waiters.push(res));
    }
    release(): void {
        const w = this.waiters.shift();
        if (w) w();
        else this.permits++;
    }
}

function raceCancel<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new AgentCancelledError());
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new AgentCancelledError());
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            v => { signal.removeEventListener('abort', onAbort); resolve(v); },
            e => { signal.removeEventListener('abort', onAbort); reject(e); },
        );
    });
}

type SingleAgentState = {
    messages: ChatMessage[];
    callback?: IAgentCallback;
    systemMessage?: ChatMessage;
    tools: AgentTool[];
    signal?: AbortSignal;
    /** 本轮用户 query 的简略摘要，随 state 透传到工具节点，仅用于“开始执行工具”日志定位是哪条 query 触发的调用 */
    queryBrief: string;
};

/**
 * 使用 LangGraph 的 StateGraph 构建的 Agent 服务
 * 提供更灵活的工作流控制和状态管理
 */
export class SingleAgentService extends AgentServiceBase {
    override get supportsSteering(): boolean { return true; }

    protected modelService: IModelService;
    protected toolService?: IAgentToolService;
    protected staticSystemPrompts: string[];
    protected dynamicSystemPrompts: string[];
    protected modelCallTimeout?: number;
    protected compactor?: ConversationCompactor;
    protected toolOverflowDir: string;
    /** 工具绑定跳过告警只发一次，避免每轮刷日志 */
    private toolCallWarned = false;
    /** 当前请求归属的 channel session db id，供 Agent capability plugin 使用。
     *  必传——caller（AgentRunner / ReActAgentService 子任务路径）务必把 T_ChannelSessionId 注册进容器。 */
    protected channelSessionId: number;
    /** 能力插件：把 system prompt + 工具 + turn 末尾副作用打包成可插拔单元，注册进容器即生效。
     *  新子系统走这条路接入，无需再改本类。生命周期归注册方，本类只消费不 dispose。 */
    protected plugins: IAgentPlugin[];

    constructor(
        @inject(IModelService) modelService: IModelService,
        @inject(T_ToolOverflowDir) toolOverflowDir: string,
        @inject(T_ChannelSessionId) channelSessionId: number,
        @inject(T_StaticSystemPrompts, { optional: true }) staticSystemPrompts?: string[],
        @inject(T_DynamicSystemPrompts, { optional: true }) dynamicSystemPrompts?: string[],
        @inject(ILoggerService, { optional: true }) loggerService?: ILoggerService,
        @inject(IAgentSaverService, { optional: true }) agentSaver?: IAgentSaverService,
        @inject(IAgentToolService, { optional: true }) toolService?: IAgentToolService,
        @inject(T_ModelCallTimeout, { optional: true }) modelCallTimeout?: number,
        @inject(IConversationCompactor, { optional: true }) compactor?: ConversationCompactor,
        @inject(IAgentPlugin, { optional: true }) plugins?: IAgentPlugin[],
    ) {
        super(loggerService, agentSaver);
        this.modelService = modelService;
        this.toolService = toolService;
        this.staticSystemPrompts = staticSystemPrompts ?? [];
        this.dynamicSystemPrompts = dynamicSystemPrompts ?? [];
        this.modelCallTimeout = modelCallTimeout;
        this.compactor = compactor;
        this.toolOverflowDir = toolOverflowDir;
        this.channelSessionId = channelSessionId;
        this.plugins = plugins ?? [];
    }

    override addStaticSystemPrompts(prompts: string[]): void {
        this.staticSystemPrompts.unshift(...prompts);
    }

    override addDynamicSystemPrompts(prompts: string[]): void {
        this.dynamicSystemPrompts.push(...prompts);
    }

    /**
     * 构造本轮的插件上下文。stream 入口造一份贯穿 buildSystemMessage / buildTools / onTurnCompleted，
     * 保证同一轮内各钩子看到的 query 与 saver 一致。
     */
    protected buildPluginContext(query: MessageContent): AgentPluginContext {
        return {
            query: contentToString(query),
            channelSessionId: this.channelSessionId,
            saver: this.saverService,
            logger: this.loggerService?.getLogger('AgentPlugin'),
        };
    }

    /**
     * 收集插件的 system prompt。并发取、按插件声明顺序保序拼接；
     * 单个插件抛错降级为日志告警并跳过——插件是可选扩展，不该因一个实现出错整轮失败。
     */
    protected async collectPluginPrompts(kind: AgentPluginPromptKind, ctx: AgentPluginContext): Promise<string[]> {
        if (this.plugins.length === 0) return [];
        const results = await Promise.all(this.plugins.map(async plugin => {
            const fn = kind === AgentPluginPromptKind.Static ? plugin.getStaticSystemPrompt : plugin.getDynamicSystemPrompt;
            if (!fn) return undefined;
            try {
                return await fn.call(plugin, ctx);
            } catch (err: any) {
                this.logger?.warn(`插件 ${plugin.name} 生成 ${kind} system prompt 失败，已跳过: ${formatError(err, true)}`);
                return undefined;
            }
        }));
        return results.filter((text): text is string => !!text?.trim());
    }

    /** 收集插件工具。单个插件抛错降级为日志告警并跳过，其余插件照常生效。 */
    protected async collectPluginTools(ctx: AgentPluginContext): Promise<AgentTool[]> {
        if (this.plugins.length === 0) return [];
        const results = await Promise.all(this.plugins.map(async plugin => {
            if (!plugin.getTools) return [];
            try {
                return await plugin.getTools(ctx);
            } catch (err: any) {
                this.logger?.warn(`插件 ${plugin.name} 生成工具失败，已跳过: ${formatError(err, true)}`);
                return [];
            }
        }));
        return results.flat();
    }

    /**
     * 构建本轮 system message（静态块 + 动态块两个 content part）
     *
     * ctx 统一排在首位，与 buildTools / collectPlugin* / notifyPluginsTurnCompleted 一致。
     */
    protected async buildSystemMessage(ctx: AgentPluginContext, _query: MessageContent, callback?: IAgentCallback): Promise<ChatMessage | undefined> {
        // ── 静态部分（跨请求不变，可被 prompt caching 缓存） ──
        const staticParts: string[] = [...this.staticSystemPrompts];
        if (this.canUseUpdatePlan(callback)) staticParts.unshift(UPDATE_PLAN_PROMPT);
        staticParts.push(...await this.collectPluginPrompts(AgentPluginPromptKind.Static, ctx));

        // ── 动态部分（每次请求可能变化） ──
        const dynamicParts: string[] = [...this.dynamicSystemPrompts];
        dynamicParts.push(...await this.collectPluginPrompts(AgentPluginPromptKind.Dynamic, ctx));

        const contentBlocks: Array<{ type: string; text: string }> = [];
        const staticContent = staticParts.join("\n\n").trim();
        if (staticContent) contentBlocks.push({ type: ContentPartType.Text, text: staticContent });
        const dynamicContent = dynamicParts.join("\n\n").trim();
        if (dynamicContent) contentBlocks.push({ type: ContentPartType.Text, text: dynamicContent });
        if (contentBlocks.length === 0) return undefined;
        return { role: MessageRole.System, content: contentBlocks };
    }

    private canUseUpdatePlan(callback?: IAgentCallback): boolean {
        if (!callback?.supportsTaskPlan || this.modelService.getLLMInfo().toolCall === false) return false;
        const maxTools = this.modelService.config.maxTools;
        return maxTools == null || maxTools > (callback.turnTools?.length ?? 0);
    }

    /**
     * 构建本轮所有可用工具（toolService + 能力插件）
     *
     * 插件工具追加在最末：同名去重时框架自有工具胜出，maxTools 截断也优先砍插件工具。
     * ctx 统一排在首位（也是必需参数唯一能放的位置——不能跟在可选的 callback / signal 之后）。
     */
    protected async buildTools(ctx: AgentPluginContext, callback?: IAgentCallback, _signal?: AbortSignal): Promise<AgentTool[]> {
        const tools: AgentTool[] = [
            ...(callback?.turnTools ?? []),
            ...(this.canUseUpdatePlan(callback) ? [updatePlanTool] : []),
            ...(await this.toolService?.getAllTools() ?? []),
        ];
        if (this.plugins.length > 0) {
            tools.push(...await this.collectPluginTools(ctx));
        }

        // 同名工具会被 OpenAI 兼容端点判为非法请求（400），按首次出现去重
        const unique = new Map<string, AgentTool>();
        const duplicates = new Set<string>();
        for (const tool of tools) {
            if (unique.has(tool.name)) {
                duplicates.add(tool.name);
            } else {
                unique.set(tool.name, tool);
            }
        }
        if (duplicates.size > 0) {
            this.logger?.warn(`检测到同名工具，已去重保留首个: ${[...duplicates].join(', ')}`);
        }
        const deduped = [...unique.values()];

        // maxTools：部分端点（豆包、Qwen 等）对工具数量有硬上限，超过即 400 无 body
        const maxTools = this.modelService.config.maxTools;
        if (maxTools != null && deduped.length > maxTools) {
            const dropped = deduped.slice(maxTools).map(t => t.name);
            this.logger?.warn(`工具数量 ${deduped.length} 超过模型 maxTools=${maxTools}，已按声明顺序截断，丢弃: ${dropped.join(', ')}`);
            return deduped.slice(0, maxTools);
        }
        return deduped;
    }

    /**
     * 调用模型节点
     */
    private async callModelNode(state: SingleAgentState) {
        const callback = state.callback;
        const caps = this.modelService.getLLMInfo();
        if (state.tools.length > 0) {
            if (caps.toolCall === false) {
                // 目录/配置声明不支持工具调用：不绑定（绑定会直接 400），agent 以纯对话运行
                if (!this.toolCallWarned) {
                    this.toolCallWarned = true;
                    this.logger?.warn(`模型 ${this.modelService.config.model} 不支持工具调用，已跳过工具绑定，agent 将以纯对话运行；如为目录误判，可在模型配置中设置 llmInfo: { toolCall: true }`);
                }
            } else {
                this.modelService.bindTools(state.tools);
            }
        }

        // 自动 compact：input_tokens 超过阈值时压缩早期消息
        // contextWindow：显式配置 > models.dev 目录 > 默认值
        const contextWindow = caps.contextWindow ?? DEFAULT_MAX_HISTORY_TOKENS;
        if (this.compactor && !(callback?.resumeFromHistory && state.messages.length === 0)) {
            const allMessages = await this.saverService.getAllMessages();
            const savedTokens = parseInt(await this.saverService.getMetadata(METADATA_KEY_INPUT_TOKENS) ?? '0', 10);
            if (this.compactor.shouldCompact(savedTokens, allMessages, contextWindow)) {
                const postMessage = await this.compactor.compact(allMessages);
                const compactedIds = allMessages.map(m => m.id);
                await this.saverService.applyCompaction(compactedIds, postMessage);
            }
        }

        const savedHistory = await this.saverService.getMessages();
        if (!savedHistory || savedHistory.length === 0) {
            throw new Error('historyMessages is empty, cannot call model');
        }
        // 历史可能由其它 provider 产生（如 Anthropic 的 tool_use/input_json_delta 块），
        // 送模型前归一化，避免 OpenAI 兼容端点 400（content type 类型错误）
        const messages: ChatMessage[] = [
            ...(state.systemMessage ? [state.systemMessage] : []),
            ...await Promise.all(savedHistory.map(async message => normalizeMessageForModel({
                ...message,
                content: await resolveMessageAttachments(message.content, !!caps.vision),
            }))),
        ];

        if (state.signal?.aborted) throw new AgentCancelledError();

        const mergedSignal = this.modelCallTimeout != null
            ? AbortSignal.any([state.signal, AbortSignal.timeout(this.modelCallTimeout)].filter(Boolean) as AbortSignal[])
            : state.signal;

        let lastChunk: ChatMessage | undefined;
        const emitStream = async () => {
            if (!callback?.onStreamMessage || !lastChunk) return;
            await callback.onStreamMessage(lastChunk);
        };
        try {
            const stream = await this.modelService.stream(messages, { signal: mergedSignal });
            let lastStreamCallTime = 0;
            for await (const chunk of stream) {
                if (mergedSignal?.aborted) throw new AgentCancelledError();
                lastChunk = chunk;
                const now = Date.now();
                if (now - lastStreamCallTime >= 200) {
                    lastStreamCallTime = now;
                    await emitStream();
                }
            }
            await emitStream();
        } catch (err: any) {
            if (state.signal?.aborted) throw new AgentCancelledError();
            if (err instanceof AgentCancelledError) throw err;
            const cfg = this.modelService.config;
            this.logger?.error(
                `模型调用失败 [provider=${cfg.provider} model=${cfg.model} baseURL=${cfg.baseURL ?? ''}] ${formatError(err, true)}\n` +
                `${SingleAgentService.dumpRequest(messages, state.tools)}`,
            );
            throw err;
        }
        if (!lastChunk) {
            throw new Error('模型流结束，但没有返回任何消息');
        }

        // 部分 provider（Ollama / 某些 OpenAI 兼容端点）不返回 tool_call.id，补一个 uuid。
        // 必须补在入 saver 之前：callToolsNode 从 saver 重读 tool_calls，补齐后
        // saver / 回调下发 / 工具执行三方看到同一个 id，AIMessage 与 ToolMessage 的配对也才稳定。
        if (lastChunk.tool_calls?.length) {
            for (const tc of lastChunk.tool_calls) {
                if (!tc.id) tc.id = uuidv4();
            }
        }

        if (lastChunk.usage) {
            if (this.compactor) {
                await this.saverService.setMetadata(METADATA_KEY_INPUT_TOKENS, String(lastChunk.usage.input_tokens));
            }
            await callback?.onUsage?.(lastChunk.usage);
            delete lastChunk.usage;
        }

        SingleAgentService.assertActionableModelOutput(lastChunk);

        return { messages: [lastChunk] };
    }

    /**
     * thinking / signature 只用于模型内部续接，当前渠道不会把它们渲染给用户。
     * 若模型既没有可显示内容也没有工具调用，继续执行只会把本轮静默地当成成功结束。
     */
    private static assertActionableModelOutput(message: ChatMessage): void {
        if (message.tool_calls?.length || SingleAgentService.hasRenderableContent(message.content)) return;

        const stopReason = message.additional_kwargs?.stop_reason
            ?? message.additional_kwargs?.finish_reason;
        if (stopReason === 'max_tokens' || stopReason === 'length') {
            throw new Error('模型输出达到最大 Token 限制，但未生成可显示内容或工具调用，请重试或调整 thinking/maxTokens 配置');
        }
        const reason = stopReason ? `，stop_reason=${stopReason}` : '';
        throw new Error(`模型未生成可显示内容或工具调用${reason}`);
    }

    private static hasRenderableContent(content: MessageContent | undefined): boolean {
        if (typeof content === 'string') return content.trim().length > 0;
        if (!Array.isArray(content)) return false;

        return content.some((part: any) => {
            if (typeof part === 'string') return part.trim().length > 0;
            if (!part || typeof part !== 'object') return false;
            switch (part.type) {
                case 'text':
                    return typeof part.text === 'string' && part.text.trim().length > 0;
                case 'image_url':
                    return Boolean(part.image_url?.url);
                case 'inlineData':
                    return Boolean(part.inlineData?.data);
                case 'image':
                case 'audio':
                case 'document':
                    return Boolean(part.data || part.dataUrl);
                default:
                    return false;
            }
        });
    }

    private static isImagePart(part: any): boolean {
        return part?.type === ContentPartType.Image || part?.type === ContentPartType.ImageUrl;
    }

    /**
     * 模型不支持图片输入时（models.dev 目录未收录或声明不支持），把 content 中的
     * 图片 part 替换为一条文本说明，避免发给文本模型触发 400。
     * 采用“转换注入”而非静默丢弃：模型明确知道有图片但看不到，回答时能如实告知
     * 用户（与 opencode 的 SYNTHETIC_ATTACHMENT_PROMPT 同思路）。支持图片时原样返回。
     */
    private async degradeUnsupportedImages(content: MessageContent, source: "user" | "tool" = "user"): Promise<MessageContent> {
        if (!Array.isArray(content)) return content;
        if (this.modelService.getLLMInfo().vision) return content;
        const imageCount = content.filter(SingleAgentService.isImagePart).length;
        if (imageCount === 0) return content;
        const note = source === "tool"
            ? `[工具返回的 ${imageCount} 张图片已忽略：当前模型不支持图片输入]`
            : `[已忽略 ${imageCount} 张图片：当前模型不支持图片输入]`;
        // 配置指引只进日志：note 会进模型上下文，对模型与用户都只陈述事实
        this.logger?.info(`模型不支持图片输入，已降级 ${imageCount} 张图片为文本说明（source=${source}）；如模型实际支持图片，可在模型配置中设置 llmInfo: { vision: true }`);
        return [
            { type: ContentPartType.Text, text: note },
            ...content.filter(part => !SingleAgentService.isImagePart(part)),
        ];
    }

    /**
     * 工具执行节点 - 替代 ToolNode
     *
     * 边审批边执行：审批串行（callback.executeTool 走 session 的全局交互队列，主/子 agent
     * 的审批被序列化、用户逐个点击），但某个工具一旦批准即放入“在途集合”立刻执行，不等其余
     * 审批完成。最后等在途集合排空。并发由信号量限流，避免免审批工具瞬间全部涌入。
     * ToolMessage 按 tool_calls 原顺序占位回填，保证与 AIMessage 的配对稳定。
     */
    protected isInternalTool(_name: string): boolean {
        return false;
    }

    private async callToolsNode(state: SingleAgentState) {
        const callback = state.callback;
        const messages = await this.saverService.getMessages();
        if (!messages || messages.length === 0) {
            throw new Error('historyMessages is empty, cannot execute tools');
        }
        const lastMessage = messages[messages.length - 1];

        const toolCalls = lastMessage.tool_calls || [];
        if (toolCalls.length === 0) {
            return { messages: [] };
        }
        const toolMap = new Map(state.tools.map(t => [t.name, t]));

        // 按原 index 占位（稀疏），最后统一补齐未填充槽位，保持与 tool_calls 的顺序配对
        const toolMessages: ChatMessage[] = new Array(toolCalls.length);
        const cancelledMsg = (tc: ChatToolCall): ChatMessage =>
            ({ role: MessageRole.Tool, tool_call_id: tc.id ?? "", content: "Cancelled", status: "error" });

        const sem = new Semaphore(PARALLEL_TOOL_LIMIT);
        const inFlight: Promise<void>[] = [];

        for (let i = 0; i < toolCalls.length; i++) {
            const toolCall = toolCalls[i];
            if (state.signal?.aborted || callback?.steering?.hasPending) break;

            // 审批：串行 await（全局交互队列把跨 agent 的审批序列化，用户逐个点击）
            let approval: ToolApproval | undefined;
            if (callback?.executeTool && toolMap.get(toolCall.name) !== updatePlanTool && !this.isInternalTool(toolCall.name)) {
                const steering = callback.steering;
                const interrupt = steering ? new AbortController() : undefined;
                const unwatch = interrupt ? steering?.watchInterruptibleStep(interrupt) : undefined;
                const approvalSignal = interrupt
                    ? (state.signal ? AbortSignal.any([state.signal, interrupt.signal]) : interrupt.signal)
                    : state.signal;
                try {
                    approval = await raceCancel(callback.executeTool(toolCall, approvalSignal), approvalSignal);
                } catch (err) {
                    if (err instanceof AgentCancelledError) break;
                    throw err;
                } finally {
                    unwatch?.();
                }
            }
            if (callback?.steering?.hasPending) break;
            if (approval === ToolApproval.Deny) {
                toolMessages[i] = { role: MessageRole.Tool, tool_call_id: toolCall.id || "", content: `Tool call rejected by user`, status: "error" };
                continue;
            }

            // 批准即执行：放入在途集合，不阻塞下一个审批（哪个批准哪个开跑）
            const idx = i;
            inFlight.push((async () => {
                await sem.acquire();
                try {
                    if (state.signal?.aborted || callback?.steering?.hasPending) { toolMessages[idx] = cancelledMsg(toolCall); return; }
                    toolMessages[idx] = await this.runSingleTool(toolCall, toolMap, idx, state.signal, callback, state.queryBrief);
                } catch (error: any) {
                    if (error instanceof AgentCancelledError) {
                        toolMessages[idx] = cancelledMsg(toolCall);
                    } else {
                        this.logger?.info(`执行工具错误 ${toolCall.name} 错误: ${formatError(error, true)}`);
                        toolMessages[idx] = { role: MessageRole.Tool, tool_call_id: toolCall.id || "", content: `Execute Tool ${toolCall.name} Error: ${truncateForLog(formatError(error))}`, status: "error" };
                    }
                } finally {
                    sem.release();
                }
            })());
        }

        // 等在途全部完成（边批边跑、最后排空在途集合，而非预收集后 Promise.all 一个批次）
        await Promise.allSettled(inFlight);

        // 取消补偿：未审批到 / 中途 abort 的 tool_calls 全部补 Cancelled，保持与 AIMessage 配对完整
        for (let i = 0; i < toolCalls.length; i++) {
            if (!toolMessages[i]) toolMessages[i] = cancelledMsg(toolCalls[i]);
        }

        return { messages: toolMessages };
    }

    /** 执行单个已批准的工具：invoke → MCP 标准化 → 截断溢出落盘 → 图片缩放。
     *  取消（AgentCancelledError）与工具自身错误均向上抛，由调用方归一处理。 */
    private async runSingleTool(
        toolCall: ChatToolCall,
        toolMap: Map<string, AgentTool>,
        i: number,
        signal?: AbortSignal,
        callback?: IAgentCallback,
        queryBrief?: string,
    ): Promise<ChatMessage> {
        const tool = toolMap.get(toolCall.name);
        if (!tool) throw new Error(`Tool not found`);

        // LLM 有时会将数组/对象参数 JSON 序列化成字符串，先做一次反解析
        const parsedArgs = SingleAgentService.parseStringArgs(toolCall.args);
        this.logger?.info(`开始执行工具 ${tool.name} query: ${queryBrief ?? '(无)'} 参数: ${truncate(JSON.stringify(parsedArgs), 300)}`);

        // think 预留：thinkId 在这里生成并随 config 透传给工具。会开启子思考流的工具
        // （如 spawn_agent 派发子 agent）在流程真正启动时调 onCreateThink 声明一次，此处
        // 立刻把 thinkId/taskId 关联到本次 tool_call 落库 + 下发 —— 用户因此无需等子任务结束
        // 就能查看思考过程（子 agent 的消息本就实时写入 thinks，见 TaskBackedSaver，缺的
        // 只是 thinkId 的告知时机）。
        // 落库用 MessageKind.Command：think 可能长时间运行，期间刷新页面仍要能进入；
        // 该 kind 不进 LLM 上下文与压缩（getMessages 只取 Normal），故不污染对话。
        // thinkId/taskId 按既有约定存独立列（见 stream 里的 pushOptions），不进消息体；
        // 下发给渠道的那份仍挂在 additional_kwargs 上（ws handler 从那里读）。
        // 绝大多数工具不调用 onCreateThink，预留的 id 直接丢弃，无任何副作用。
        const thinkId = uuidv4();
        let thinkCreated = false;
        const onCreateThink: OnCreateThinkFn = async (createdTaskId) => {
            if (thinkCreated) return;
            thinkCreated = true;
            const placeholder: ChatMessage = {
                role: MessageRole.Tool,
                tool_call_id: toolCall.id || "",
                content: "",
                status: "running",
            };
            try {
                await this.saverService.pushMessage(placeholder, {
                    kind: MessageKind.Command,
                    thinkId,
                    taskId: createdTaskId,
                });
            } catch (err: any) {
                this.logger?.warn(`落库 think 运行中占位消息失败 ${tool.name}: ${formatError(err, true)}`);
            }
            try {
                await callback?.onMessage?.({
                    ...placeholder,
                    additional_kwargs: { thinkId, taskId: createdTaskId },
                });
            } catch (err: any) {
                this.logger?.warn(`推送 think 运行中占位消息失败 ${tool.name}: ${formatError(err, true)}`);
            }
        };

        const result = await raceCancel(
            tool.invoke(parsedArgs, { signal, thinkId, onCreateThink }),
            signal,
        );

        // 标准化为 MCP 格式（自动检测和转换各种格式）
        let mcpResult = normalizeToMCPResult(result);

        // 单条 result 过大时纯头部截断 + 溢出落盘，防止 token 一下被打爆。失败降级为不带路径的截断。
        try {
            mcpResult = await truncateMCPToolResult(mcpResult, {
                spillDir: this.toolOverflowDir,
                toolCallId: toolCall.id ?? `noid-${Date.now()}-${i}`,
                toolName: tool.name,
            });
        } catch (err: any) {
            this.logger?.warn(`工具结果截断失败 ${tool.name}: ${formatError(err, true)}`);
        }

        const resultStr = JSON.stringify(mcpResult);
        this.logger?.info(`执行工具结束 ${tool.name} 结果: ${truncate(resultStr, 300)}`);

        // 优先用工具经 onCreateThink 声明的预留 id；兼容仅在 _meta 里回传 thinkId 的工具。
        const resultThinkId = thinkCreated ? thinkId : mcpResult._meta?.thinkId;
        const taskId = mcpResult._meta?.taskId;
        // 将 MCP 结果转为 MessageContent：单条纯文本直接用 string，否则转为多模态数组。
        // MCPContent 与 ContentPart 形状大体兼容（image_url 顶层 url/image_url 两种形态由 resizeImagesInContent 统一处理）
        const rawContent: MessageContent = !mcpResult.isError && mcpResult.content.length === 1 && mcpResult.content[0].type === MCPContentType.Text
            ? mcpResult.content[0].text
            : mcpResult.content as unknown as ContentPart[];
        // 模型不支持图片时先降级为文本说明，再对剩余图片统一缩放
        const content = await this.resizeImagesInContent(await this.degradeUnsupportedImages(rawContent, "tool"));

        const extra: Record<string, unknown> = {};
        if (resultThinkId) extra.thinkId = resultThinkId;
        if (taskId) extra.taskId = taskId;
        return {
            role: MessageRole.Tool,
            tool_call_id: toolCall.id || "",
            content,
            status: mcpResult.isError ? "error" : "success",
            additional_kwargs: Object.keys(extra).length > 0 ? extra : undefined,
        };
    }

    /** 模型调用 400/500 时把消息序列与工具列表摘要打到日志，便于定位（如同名工具 / 空 content / tool_calls 与 ToolMessage 不配对等） */
    private static dumpRequest(messages: ChatMessage[], tools: AgentTool[]): string {
        const msgLines = messages.map((m, i) => {
            const role = m.role;
            const contentInfo = typeof m.content === 'string'
                ? `text(${m.content.length})`
                : Array.isArray(m.content)
                    ? `parts[${m.content.length}]:${m.content.map((p: any) => p?.type ?? typeof p).join(',')}`
                    : `empty`;
            const tc = m.tool_calls?.length ? ` tool_calls=[${m.tool_calls.map(c => `${c.name}#${c.id ?? ''}`).join(',')}]` : '';
            const tcid = m.tool_call_id ? ` tool_call_id=${m.tool_call_id}` : '';
            return `  [${i}] ${role} ${contentInfo}${tc}${tcid}`;
        }).join('\n');
        const toolNames = tools.map(t => t.name).join(', ');
        return `messages(${messages.length}):\n${msgLines}\ntools(${tools.length}): ${toolNames}`;
    }

    /** LLM 有时将数组/对象参数 JSON 序列化成字符串，此函数将顶层字符串值中的 JSON 反解析回来 */
    private static parseStringArgs(args: Record<string, any>): Record<string, any> {
        const result: Record<string, any> = {};
        for (const [k, v] of Object.entries(args)) {
            if (typeof v === 'string' && (v.startsWith('[') || v.startsWith('{'))) {
                try { result[k] = JSON.parse(v); continue; } catch {}
            }
            result[k] = v;
        }
        return result;
    }

    private agentNext(state: SingleAgentState): GraphNodeType | typeof END {
        const lastMessage = state.messages[state.messages.length - 1];
        if (lastMessage?.tool_calls?.length) return GraphNodeType.TOOLS;
        if (state.callback?.steering?.hasPending) return GraphNodeType.AGENT;
        state.callback?.steering?.close();
        return END;
    }

    private async runModelWithSteering(state: SingleAgentState, conversation: ChatMessage[]) {
        const steering = state.callback?.steering;
        if (!steering) return this.callModelNode(state);

        while (!state.signal?.aborted) {
            for (let input = steering.shift(); input; input = steering.shift()) {
                let content = await input.prepare();
                content = await this.resizeImagesInContent(await this.degradeUnsupportedImages(content));
                const message = { role: MessageRole.Human, content };
                await this.saverService.pushMessage(message);
                conversation.push(message);
                await input.onPersisted?.(content);
                if (state.signal?.aborted) throw new AgentCancelledError();
            }

            const request = new AbortController();
            const unwatch = steering.watchInterruptibleStep(request);
            try {
                const signal = state.signal ? AbortSignal.any([state.signal, request.signal]) : request.signal;
                const result = await this.callModelNode({ ...state, signal });
                if (!request.signal.aborted) return result;
            } catch (error) {
                if (!request.signal.aborted || state.signal?.aborted) throw error;
            } finally {
                unwatch();
            }
        }
        throw new AgentCancelledError();
    }

    /**
     * 流式处理用户查询
     */
    override async stream(query: MessageContent, callback: IAgentCallback, signal?: AbortSignal): Promise<ChatMessage[]> {
        // 将本次用户消息压入历史（模型不支持图片时先降级为文本说明，图片 part 再统一缩放）
        query = await this.degradeUnsupportedImages(query);
        query = await this.resizeImagesInContent(query);
        if (!callback.resumeFromHistory) {
            await this.saverService.pushMessage({ role: MessageRole.Human, content: query });
        }

        const outputMessages: ChatMessage[] = [];
        const conversation: ChatMessage[] = callback.resumeFromHistory
            ? [] : [{ role: MessageRole.Human, content: query }];
        // 本轮插件上下文造一份，贯穿 prompt / 工具 / turn 末尾三个钩子，保证各钩子看到同一份 query。
        const ctx = this.buildPluginContext(await resolveMessageAttachments(query, false));

        try {
            const [systemMessage, tools] = await Promise.all([
                this.buildSystemMessage(ctx, query, callback),
                this.buildTools(ctx, callback, signal),
            ]);

            // 流程日志：输入与 systemPrompt 合并成一条输出（多 session 并发时不被其他日志插队），
            // 按 buildSystemMessage 的约定（content part 顺序为 [静态块, 动态块]）分开全量打印，
            // 便于分别排查静态拼装与动态注入（current-time / 记忆菜单等）问题。
            const sysBlocks = (systemMessage?.content as Array<{ type: string; text: string }> | undefined) ?? [];
            const [staticText, dynamicText] = sysBlocks.map(b => b.text.trim());
            const fmt = (label: string, text: string | undefined) =>
                text ? `${label}(${text.length} 字):\n${text}` : `${label}: (无)`;
            const toolNames = tools.map(tool => tool.name);
            // 本轮输入摘要只截一份：“本轮输入”日志与工具执行日志里的 queryBrief 共用，
            // 两处看到的内容完全一致，方便按日志反查是哪条 query 触发的工具调用。
            const queryBrief = truncate(contentToString(query), 100);
            this.logger?.info(`本轮输入: ${queryBrief}\n`
                + (sysBlocks.length
                    ? `${fmt('staticPrompt', staticText)}\n\n${fmt('dynamicPrompt', dynamicText)}`
                    : 'systemPrompt: (无)')
                + `\n\ntools(${toolNames.length}): ${toolNames.length ? toolNames.join(', ') : '(无)'}`);

            const graph = new StateGraph<SingleAgentState>()
                .addNode(GraphNodeType.AGENT, state => this.runModelWithSteering(state, conversation))
                .addNode(GraphNodeType.TOOLS, this.callToolsNode.bind(this))
                .addEdge(START, GraphNodeType.AGENT)
                .addConditionalEdges(GraphNodeType.AGENT, this.agentNext.bind(this))
                .addEdge(GraphNodeType.TOOLS, GraphNodeType.AGENT);
            // this.logger?.info(`开始执行 Agent ${query}  system: ${systemMessage?.content}`);
            const graphStream = graph.stream(
                { messages: [], callback, systemMessage, tools, signal, queryBrief },
            );

            // 处理流式输出，每条输出消息压入历史
            for await (const update of graphStream) {
                for (const [, nodeOutput] of Object.entries(update)) {
                    const messages: ChatMessage[] = (nodeOutput as any).messages || [];

                    for (const message of messages) {
                        const pause = message.role === MessageRole.AI && callback.pauseAfterMessage?.(message);
                        if (pause) callback.steering?.close();
                        outputMessages.push(message);
                        conversation.push(message);
                        // 压入历史：从 additional_kwargs 中取出 thinkId / taskId 作为独立参数，不存入消息体
                        const thinkId = message.additional_kwargs?.thinkId as string | undefined;
                        const taskId = message.additional_kwargs?.taskId as string | undefined;
                        if (thinkId) delete message.additional_kwargs!.thinkId;
                        if (taskId) delete message.additional_kwargs!.taskId;
                        const pushOptions = thinkId || taskId ? { thinkId, taskId } : undefined;
                        await this.saverService.pushMessage(message, pushOptions);

                        if (callback.onMessage) {
                            if (thinkId || taskId) {
                                message.additional_kwargs = { ...message.additional_kwargs };
                                if (thinkId) message.additional_kwargs.thinkId = thinkId;
                                if (taskId) message.additional_kwargs.taskId = taskId;
                            }
                            await callback.onMessage(message);
                            if (message.additional_kwargs) {
                                if (thinkId) delete message.additional_kwargs.thinkId;
                                if (taskId) delete message.additional_kwargs.taskId;
                            }
                        }
                        if (pause) return outputMessages;
                    }
                }
                // tools node 的补偿消息已全部写入 saver，配对完整后再抛出
                if (signal?.aborted) throw new AgentCancelledError();
            }
        } catch (err) {
            await this.recordException(err);
            throw err;
        } finally {
            callback.steering?.close();
        }
        // turn 末尾副作用由插件以 fire-and-forget 方式处理。
        this.notifyPluginsTurnCompleted(ctx, conversation);

        return outputMessages;
    }

    /**
     * turn 末尾通知各插件（fire-and-forget，适用于 memory / agenda 等抽取能力）：
     * 不 await 返回的 promise，同步抛错与 reject 都只降级为日志，不影响本轮响应。
     */
    protected notifyPluginsTurnCompleted(ctx: AgentPluginContext, conversation: ChatMessage[]): void {
        if (this.plugins.length === 0) return;

        const turn: AgentTurn = { conversation };

        for (const plugin of this.plugins) {
            if (!plugin.onTurnCompleted) continue;
            try {
                Promise.resolve(plugin.onTurnCompleted(turn, ctx)).catch((err: any) => {
                    this.logger?.warn(`插件 ${plugin.name} onTurnCompleted 异步失败: ${formatError(err, true)}`);
                });
            } catch (err: any) {
                this.logger?.warn(`插件 ${plugin.name} onTurnCompleted 失败: ${formatError(err, true)}`);
            }
        }
    }
}
