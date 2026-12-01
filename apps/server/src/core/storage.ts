import { mkdir, readFile, rm, stat, writeFile, statfs } from 'node:fs/promises';
import path from 'node:path';

export type StorageKind = 'uploads' | 'transcripts' | 'evidence';
const KINDS: StorageKind[] = ['uploads', 'transcripts', 'evidence'];
const KEY = /^[A-Za-z0-9_-]{8,80}(\.[a-z0-9]{1,8})?$/;

/** Files under DATA_DIR. Keys are random identifiers; user-supplied names never become paths. */
export class Storage {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async init(): Promise<void> {
    for (const kind of KINDS) await mkdir(path.join(this.root, kind), { recursive: true });
  }

  private resolve(kind: StorageKind, key: string): string {
    if (!KINDS.includes(kind) || !KEY.test(key)) throw new Error('Invalid storage key');
    const full = path.resolve(this.root, kind, key);
    if (!full.startsWith(path.join(this.root, kind) + path.sep)) throw new Error('Invalid storage path');
    return full;
  }

  async write(kind: StorageKind, key: string, data: Buffer | string): Promise<void> {
    await writeFile(this.resolve(kind, key), data, { mode: 0o640 });
  }

  async read(kind: StorageKind, key: string): Promise<Buffer> {
    return readFile(this.resolve(kind, key));
  }

  async exists(kind: StorageKind, key: string): Promise<boolean> {
    try {
      await stat(this.resolve(kind, key));
      return true;
    } catch {
      return false;
    }
  }

  async remove(kind: StorageKind, key: string): Promise<void> {
    await rm(this.resolve(kind, key), { force: true });
  }

  async disk(): Promise<{ totalBytes: number; freeBytes: number }> {
    const s = await statfs(this.root);
    return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
  }
}
