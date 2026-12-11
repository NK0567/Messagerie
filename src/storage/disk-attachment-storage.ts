import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { MailAttachmentStorage } from '../mail-options.js';

const UNSAFE_FILENAME_CHARS = /[^a-zA-Z0-9._-]+/g;
const ABSOLUTE_PATH_PATTERN = /^([a-zA-Z]:)?[/\\]/;

function sanitizeFileName(fileName: string): string {
  return fileName.replace(UNSAFE_FILENAME_CHARS, '_');
}

function assertSafeKey(storageKey: string): void {
  const segments = storageKey.split(/[/\\]/);
  if (segments.includes('..') || ABSOLUTE_PATH_PATTERN.test(storageKey)) {
    throw new Error(`Cle de stockage invalide : ${storageKey}`);
  }
}

export class DiskAttachmentStorage implements MailAttachmentStorage {
  constructor(private readonly rootDir: string) {}

  async save(content: Buffer, fileName: string): Promise<string> {
    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const storageKey = `${year}/${month}/${randomUUID()}-${sanitizeFileName(fileName)}`;

    const fullPath = path.join(this.rootDir, storageKey);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content);

    return storageKey;
  }

  async read(storageKey: string): Promise<Buffer> {
    assertSafeKey(storageKey);
    return fs.readFile(path.join(this.rootDir, storageKey));
  }

  async delete(storageKey: string): Promise<void> {
    assertSafeKey(storageKey);
    await fs.rm(path.join(this.rootDir, storageKey), { force: true });
  }
}
