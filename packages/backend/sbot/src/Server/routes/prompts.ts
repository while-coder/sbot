import express from 'express';
import { getAgendaPromptsDir } from 'agent.agenda';
import { getMemoryPromptsDir } from 'agent.memory';
import { getSkillPromptsDir } from 'agent.skill';
import { config } from '../../Core/Config';
import { promptTreeHelper, type PromptNode } from '../helpers/promptTree';
import { api } from '../../utils';
import type { RouteContext } from './types';

export class PromptRoutes {
    register(app: express.Application, _ctx: RouteContext): void {
        const defaultDirs = [
            promptTreeHelper.PROMPTS_DIR,
            getSkillPromptsDir(),
            getMemoryPromptsDir(),
            getAgendaPromptsDir(),
        ];
        app.get('/api/prompts/files', api(req => {
            const prefix = (req.query.prefix as string || '').replace(/\\/g, '/').replace(/\/$/, '');
            const userBaseDir = config.getConfigPath('prompts', true);
            const tree = promptTreeHelper.buildFromRoots(defaultDirs, userBaseDir);
            const flatten = (nodes: PromptNode[]): { path: string; isUserOnly?: boolean }[] => {
                const out: { path: string; isUserOnly?: boolean }[] = [];
                for (const n of nodes) {
                    if (n.type === 'file') out.push({ path: n.path, ...(n.isUserOnly ? { isUserOnly: true } : {}) });
                    else if (n.children) out.push(...flatten(n.children));
                }
                return out;
            };
            if (prefix) {
                const segments = prefix.split('/');
                let nodes: PromptNode[] = tree;
                for (const seg of segments) {
                    const dir = nodes.find(n => n.type === 'dir' && n.name === seg);
                    if (!dir || !dir.children) return [];
                    nodes = dir.children;
                }
                return flatten(nodes);
            }
            return flatten(tree);
        }));
    }
}

export const promptRoutes = new PromptRoutes();
