import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export class FeishuConfigStore {
    constructor(private readonly directory: string) {}

    private key(create: boolean) {
        const file = path.join(this.directory, 'config.key');
        try {
            return readFileSync(file);
        } catch (error) {
            if (!create || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            const key = randomBytes(32);
            writeFileSync(file, key, { flag: 'wx', mode: 0o600 });
            return key;
        }
    }

    read() {
        let bytes: Buffer;
        try {
            bytes = readFileSync(path.join(this.directory, 'config.bin'));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
        }
        const decipher = createDecipheriv('aes-256-gcm', this.key(false), bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
    }

    write(data: unknown) {
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.key(true), iv);
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
        const file = path.join(this.directory, 'config.bin');
        const temp = file + '.' + iv.toString('hex') + '.tmp';
        try {
            writeFileSync(temp, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { flag: 'wx', mode: 0o600 });
            renameSync(temp, file);
        } finally {
            rmSync(temp, { force: true });
        }
    }

    remove() {
        rmSync(path.join(this.directory, 'config.bin'), { force: true });
        rmSync(path.join(this.directory, 'config.key'), { force: true });
    }
}
