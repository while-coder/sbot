"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.globalAgentToolService = exports.BuiltinProvider = void 0;
exports.createBuiltinCommandTools = createBuiltinCommandTools;
exports.initGlobalAgentToolService = initGlobalAgentToolService;
exports.refreshGlobalAgentToolService = refreshGlobalAgentToolService;
exports.refreshBuiltinTools = refreshBuiltinTools;
const scorpio_ai_1 = require("scorpio.ai");
const scorpio_command_1 = require("scorpio.command");
const node_path_1 = __importDefault(require("node:path"));
const zod_1 = require("zod");
const Config_js_1 = require("../Core/Config.js");
const PromptLoader_js_1 = require("../Core/PromptLoader.js");
const ApplyPatchTool_js_1 = require("./ApplyPatchTool.js");
var BuiltinProvider;
(function (BuiltinProvider) {
    BuiltinProvider["Command"] = "builtin_command";
    BuiltinProvider["Exa"] = "builtin_exa";
})(BuiltinProvider || (exports.BuiltinProvider = BuiltinProvider = {}));
exports.globalAgentToolService = new scorpio_ai_1.AgentToolService(scorpio_ai_1.GlobalLoggerService.getLoggerService());
async function createBuiltinCommandTools(processOwner, workdir, saver) {
    (0, scorpio_command_1.setCommandLogger)(scorpio_ai_1.GlobalLoggerService.getLogger('Tools/Command'));
    return [
        (0, scorpio_command_1.createExecCommandTool)({ description: (0, PromptLoader_js_1.loadPrompt)('tools/command/exec_command.txt'), processOwner, workdir }),
        (0, scorpio_command_1.createWriteStdinTool)(processOwner),
        (0, ApplyPatchTool_js_1.createApplyPatchTool)(workdir),
        (0, scorpio_ai_1.createAgentTool)({
            name: 'view_image',
            description: 'Load an image for visual inspection. Use a workspace-relative path or the exact filePath of an image attached to the current conversation.',
            schema: zod_1.z.object({ path: zod_1.z.string().trim().min(1) }),
            async func({ path: imagePath }) {
                try {
                    const image = saver && (node_path_1.default.isAbsolute(imagePath) || node_path_1.default.win32.isAbsolute(imagePath))
                        ? await (0, scorpio_ai_1.readSavedAttachmentImage)(saver, imagePath)
                        : await (0, scorpio_ai_1.readWorkspaceImage)(workdir, imagePath);
                    return (0, scorpio_ai_1.createSuccessResult)(image);
                }
                catch (error) {
                    return (0, scorpio_ai_1.createErrorResult)(`Could not view "${imagePath}": ${(0, scorpio_ai_1.formatError)(error)}`);
                }
            },
        }),
    ];
}
function initGlobalAgentToolService() {
    exports.globalAgentToolService.registerMcpServers(Config_js_1.config.getGlobalMcpServers());
    exports.globalAgentToolService.registerToolFactory(BuiltinProvider.Command, () => createBuiltinCommandTools(), '命令执行、文件补丁与图片查看');
    exports.globalAgentToolService.registerMcpServers({
        [BuiltinProvider.Exa]: {
            type: scorpio_ai_1.MCPTransport.Http,
            url: 'https://mcp.exa.ai/mcp',
            description: 'Exa 网页搜索',
        },
    }, ['web_search_exa']);
}
function refreshGlobalAgentToolService() {
    exports.globalAgentToolService.reset();
    initGlobalAgentToolService();
}
function refreshBuiltinTools() {
    exports.globalAgentToolService.resetProviders(BuiltinProvider.Command);
}
