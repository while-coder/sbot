import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { TextDecoder } from 'node:util';

const WINDOWS_ENCODINGS: Record<string, string> = {
    '874': 'windows-874',
    '932': 'shift_jis',
    '936': 'gbk',
    '949': 'euc-kr',
    '950': 'big5',
    '866': 'ibm866',
    '54936': 'gb18030',
};

let consoleEncoding: string | null | undefined;

function getWindowsConsoleEncoding(): string | null {
    if (consoleEncoding !== undefined) return consoleEncoding;
    consoleEncoding = null;
    try {
        const output = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'chcp'], {
            encoding: 'latin1',
            timeout: 1000,
            windowsHide: true,
        });
        // The description is localized, but the last token is the numeric code page.
        const codePage = output.match(/\b(\d+)\s*$/)?.[1];
        if (codePage) {
            consoleEncoding = WINDOWS_ENCODINGS[codePage] ?? (/^125[0-8]$/.test(codePage) ? 'windows-' + codePage : null);
        }
    } catch {
        // Continue decoding as UTF-8 if the console code page is unavailable.
    }
    return consoleEncoding;
}

/** Return the end of the complete UTF-8 prefix, leaving any split code point for the next read. */
function completeUtf8Length(bytes: Buffer): number {
    let leadIndex = bytes.length - 1;
    while (leadIndex >= 0 && bytes.length - leadIndex <= 3 && (bytes[leadIndex] & 0xc0) === 0x80) {
        leadIndex--;
    }
    if (leadIndex < 0) return bytes.length;

    const lead = bytes[leadIndex];
    const width = lead >= 0xc2 && lead <= 0xdf ? 2
        : lead >= 0xe0 && lead <= 0xef ? 3
        : lead >= 0xf0 && lead <= 0xf4 ? 4
        : 1;
    return bytes.length - leadIndex < width ? leadIndex : bytes.length;
}

export class CommandOutputDecoder {
    private readonly utf8 = new StringDecoder('utf8');
    private pending = Buffer.alloc(0);
    private legacy?: TextDecoder;

    decode(bytes: Buffer, final: boolean, truncated: boolean): string {
        if (process.platform !== 'win32') {
            return this.utf8.write(bytes) + (final || truncated ? this.utf8.end() : '');
        }

        const stream = !final || truncated;
        if (this.legacy) {
            return this.legacy.decode(bytes, { stream });
        }

        const input = this.pending.length ? Buffer.concat([this.pending, bytes]) : bytes;
        const complete = stream ? completeUtf8Length(input) : input.length;
        const prefix = input.subarray(0, complete);
        if (!isUtf8(prefix)) {
            const encoding = getWindowsConsoleEncoding();
            if (encoding) {
                this.pending = Buffer.alloc(0);
                this.legacy = new TextDecoder(encoding);
                return this.legacy.decode(input, { stream });
            }
        }

        this.pending = complete < input.length ? Buffer.from(input.subarray(complete)) : Buffer.alloc(0);
        return prefix.toString('utf8');
    }
}
