import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { MessageRole, type IAgentSaverService } from 'scorpio.ai';

export const channelFileLimit = 30 * 1024 * 1024;

function isInside(root: string, target: string) {
    const relative = path.relative(root, target);
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function readFileInside(root: string, candidate: string) {
    const actualRoot = await realpath(root);
    const actualFile = await realpath(candidate);
    if (!isInside(actualRoot, actualFile)) throw new Error('The file resolves outside the authorized directory');
    const handle = await open(actualFile, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || !stat.size || stat.size > channelFileLimit) {
            throw new Error('Choose a non-empty regular file up to 30 MB');
        }
        const buffer = Buffer.allocUnsafe(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        if (offset !== stat.size) throw new Error('The file changed during reading. Save it and try again.');
        return buffer.subarray(0, offset);
    } finally {
        await handle.close();
    }
}

export function createChannelFiles(workPath: string, attachmentDir: string, saver: IAgentSaverService) {
    const workspace = path.resolve(workPath);

    async function locateFile(input: string) {
        if (path.isAbsolute(input)) {
            const candidate = path.resolve(input);
            if (isInside(path.resolve(attachmentDir), candidate)) {
                for (const { message } of await saver.getAllMessages(true)) {
                    if (message.role !== MessageRole.Human || !Array.isArray(message.content)) continue;
                    for (const part of message.content) {
                        if (part.type === 'attachment' && part.filePath === input && typeof part.name === 'string') {
                            return { root: attachmentDir, candidate, name: part.name };
                        }
                    }
                }
            }
        } else if (!path.win32.isAbsolute(input) && !/[:\0]/.test(input)) {
            const candidate = path.resolve(workspace, input);
            if (isInside(workspace, candidate)) return { root: workspace, candidate, name: path.basename(candidate) };
        }
        throw new Error('Use a workspace-relative path or an attachment from this conversation');
    }

    async function read(input: string) {
        const file = await locateFile(input);
        return { buffer: await readFileInside(file.root, file.candidate), originalname: file.name };
    }

    return { locateFile, read };
}
