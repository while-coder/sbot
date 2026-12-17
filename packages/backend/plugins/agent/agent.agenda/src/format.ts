import { TimeUtils } from "scorpio.ai";
import {
    type AgendaItem,
    type AgendaSchedule,
    type AgendaTriggerFire,
} from "./types";
import { AGENDA_MESSAGE_PREVIEW_LEN } from "./limits";

export enum AgendaRenderMode {
    Echo = 'echo',
    Compact = 'compact',
    Sync = 'sync',
    Detail = 'detail',
}

/** 压平空白后截断，末尾加省略号提示 LLM 这不是全文（要全文走 agenda_get）。 */
function previewMessage(message: string): string {
    const flat = message.replace(/\s+/g, ' ').trim();
    if (flat.length <= AGENDA_MESSAGE_PREVIEW_LEN) return flat;
    return `${flat.slice(0, AGENDA_MESSAGE_PREVIEW_LEN)}…`;
}

/** XML 属性值转义。同时套上引号。 */
function attr(value: string): string {
    const escaped = value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    return `"${escaped}"`;
}

function renderSchedule(t: AgendaSchedule, mode: AgendaRenderMode): string {
    const parts = [
        `kind="${t.kind}"`,
        `expr=${attr(t.expr)}`,
        `action="${t.action}"`,
    ];
    if (t.window) parts.push(`window=${attr(JSON.stringify(t.window))}`);
    if (t.message && mode !== AgendaRenderMode.Echo) {
        const text = mode === AgendaRenderMode.Compact ? previewMessage(t.message) : t.message;
        parts.push(`message=${attr(text)}`);
    }
    if (t.nextFireAt) parts.push(`nextFireAt="${TimeUtils.formatIsoMinute(t.nextFireAt)}"`);
    if (t.maxFires > 0) {
        parts.push(`fireCount="${t.fireCount}"`);
        parts.push(`maxFires="${t.maxFires}"`);
    }
    if (!t.enabled) parts.push(`enabled="false"`);
    if (mode === AgendaRenderMode.Detail && t.lastFiredAt) {
        parts.push(`lastFiredAt="${TimeUtils.formatIsoMinute(t.lastFiredAt)}"`);
    }
    return `  <schedule ${parts.join(' ')} />`;
}

export function formatAgendaXml(
    item: AgendaItem,
    mode: AgendaRenderMode = AgendaRenderMode.Sync,
    fires?: AgendaTriggerFire[],
): string {
    const headParts = [
        `id="${item.id}"`,
        `status="${item.status}"`,
        `priority="${item.priority}"`,
        `assignee="${item.assignee}"`,
    ];
    if (item.assigneeName) headParts.push(`assigneeName=${attr(item.assigneeName)}`);
    if (item.dueAt) headParts.push(`dueAt="${TimeUtils.formatIsoMinute(item.dueAt)}"`);
    headParts.push(`content=${attr(item.content)}`);
    if (mode === AgendaRenderMode.Detail) {
        headParts.push(`createdAt="${TimeUtils.formatIsoMinute(item.createdAt)}"`);
        headParts.push(`updatedAt="${TimeUtils.formatIsoMinute(item.updatedAt)}"`);
        if (item.doneAt) headParts.push(`doneAt="${TimeUtils.formatIsoMinute(item.doneAt)}"`);
    }

    const children = [renderSchedule(item.schedule, mode)];
    if (fires && mode === AgendaRenderMode.Detail) children.push(formatTriggerFiresXml(fires));

    return [
        `<agenda ${headParts.join(' ')}>`,
        ...children,
        `</agenda>`,
    ].join('\n');
}

/** 渲染一组 agenda 元素，不添加外层容器。 */
export function formatAgendaRecordsXml(
    records: AgendaItem[],
    mode: AgendaRenderMode = AgendaRenderMode.Sync,
): string {
    return records.map(record => formatAgendaXml(record, mode)).join('\n');
}

/**
 * 渲染触发历史（agenda_get fires=true）。回答"昨天的巡检跑了吗、成功了吗"。
 *
 * 包含运行时间、动作及投递结果。
 * 失败时附上 fire.message 的末行（TriggerEngine 把失败原因写在"结果："那行），
 * 用末行而不是按前缀匹配，避免依赖中文字面量。
 */
export function formatTriggerFiresXml(fires: AgendaTriggerFire[]): string {
    if (fires.length === 0) return `  <fires count="0" />`;
    const lines = fires.map(f => {
        const parts = [
            `at="${TimeUtils.formatIsoMinute(f.firedAt)}"`,
            `action="${f.action}"`,
            `delivered="${f.delivered}"`,
        ];
        if (!f.delivered && f.message) {
            const lastLine = f.message.trim().split('\n').pop()?.trim();
            if (lastLine) parts.push(`result=${attr(lastLine)}`);
        }
        return `    <fire ${parts.join(' ')} />`;
    });
    return [`  <fires count="${fires.length}">`, ...lines, `  </fires>`].join('\n');
}

/** 渲染整组 records 为 LLM 可读的 XML 列表，外层包 <agenda-list>。 */
export function formatAgendaListXml(records: AgendaItem[], mode: AgendaRenderMode = AgendaRenderMode.Sync): string {
    if (records.length === 0) return `<agenda-list count="0" />`;
    const body = formatAgendaRecordsXml(records, mode);
    return `<agenda-list count="${records.length}">\n${body}\n</agenda-list>`;
}
