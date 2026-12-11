import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DiskAttachmentStorage } from './disk-attachment-storage.js';

describe('DiskAttachmentStorage', () => {
  let rootDir: string;
  let storage: DiskAttachmentStorage;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-storage-'));
    storage = new DiskAttachmentStorage(rootDir);
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('enregistre un fichier sous AAAA/MM/<uuid>-<nom nettoye> et le relit', async () => {
    const content = Buffer.from('contenu du fichier');

    const storageKey = await storage.save(content, 'mon fichier étrange.pdf');

    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    expect(storageKey.startsWith(`${year}/${month}/`)).toBe(true);
    expect(storageKey).toMatch(/_fichier_trange\.pdf$/);

    const read = await storage.read(storageKey);
    expect(read.equals(content)).toBe(true);
  });

  it('supprime un fichier existant', async () => {
    const storageKey = await storage.save(Buffer.from('a'), 'a.txt');

    await storage.delete(storageKey);

    await expect(storage.read(storageKey)).rejects.toThrow();
  });

  it("ne leve pas d'erreur en supprimant une cle qui n'existe plus", async () => {
    await expect(
      storage.delete('2026/01/deja-supprime.txt'),
    ).resolves.toBeUndefined();
  });

  it('refuse une cle contenant ..', async () => {
    await expect(storage.read('2026/../../etc/passwd')).rejects.toThrow(
      'Cle de stockage invalide',
    );
    await expect(storage.delete('../secret.txt')).rejects.toThrow(
      'Cle de stockage invalide',
    );
  });

  it('refuse une cle en chemin absolu', async () => {
    await expect(storage.read('/etc/passwd')).rejects.toThrow(
      'Cle de stockage invalide',
    );
    await expect(storage.read('C:\\Windows\\win.ini')).rejects.toThrow(
      'Cle de stockage invalide',
    );
  });
});
