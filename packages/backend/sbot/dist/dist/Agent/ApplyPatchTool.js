"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createApplyPatchTool = createApplyPatchTool;
const node_child_process_1 = require("node:child_process");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const scorpio_ai_1 = require("scorpio.ai");
const zod_1 = require("zod");
function createApplyPatchTool(workdir) {
    return (0, scorpio_ai_1.createAgentTool)({
        name: 'apply_patch',
        description: 'Apply a Git unified diff with a/ and b/ paths relative to the session workspace. Include context around edits. Use a patch with all related changes in one call.',
        schema: zod_1.z.object({
            patch: zod_1.z.string().min(1).max(1024 * 1024).describe('Unified diff, as produced by git diff.'),
        }),
        async func({ patch }) {
            if (!workdir)
                return (0, scorpio_ai_1.createErrorResult)('A session workspace is required to apply a patch.');
            const cwd = await promises_1.default.realpath(workdir);
            // Keep relative paths anchored to the session, including sessions in a repository subdirectory.
            const env = { ...process.env, GIT_CEILING_DIRECTORIES: node_path_1.default.dirname(cwd) };
            for (const name of Object.keys(env)) {
                if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|PREFIX)$/i.test(name))
                    delete env[name];
            }
            return new Promise((resolve, reject) => {
                const child = (0, node_child_process_1.spawn)('git', ['apply', '--recount', '--whitespace=nowarn', '--verbose', '-'], {
                    cwd, env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true,
                });
                let output = '';
                child.stderr.setEncoding('utf8');
                child.stderr.on('data', chunk => { output = (output + chunk).slice(-8192); });
                child.once('error', reject);
                child.once('close', code => {
                    if (code === 0) {
                        resolve({ content: [(0, scorpio_ai_1.createTextContent)(output.trim() || 'Patch applied.')] });
                    }
                    else {
                        resolve((0, scorpio_ai_1.createErrorResult)(output.trim() || `git apply failed (${code ?? 'terminated'}).`));
                    }
                });
                // Git may close stdin early if it rejects the patch. Its exit and stderr are authoritative.
                child.stdin.on('error', (error) => { if (error.code !== 'EPIPE')
                    reject(error); });
                child.stdin.end(patch.endsWith('\n') ? patch : patch + '\n', 'utf8');
            });
        },
    });
}
