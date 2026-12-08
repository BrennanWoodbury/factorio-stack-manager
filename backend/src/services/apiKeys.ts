import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DB } from '../db/index.js';
import { NotFoundError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { msg, t } from '../lib/i18n.js';

export type ApiKeyAccess = 'read' | 'write';

export interface ApiKey {
  id: string;
  name: string;
  access: ApiKeyAccess;
  createdAt: string;
}

const metadataColumns = 'id, name, access, created_at AS createdAt';
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export class ApiKeys {
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(private readonly db: DB) {}

  list(): ApiKey[] {
    return this.db.prepare<ApiKey>(`
      SELECT ${metadataColumns} FROM api_keys ORDER BY created_at DESC, rowid DESC
    `).all();
  }

  create(name: string, access: ApiKeyAccess): { key: ApiKey; token: string } {
    const key = { id: randomUUID(), name, access, createdAt: new Date().toISOString() };
    const token = 'fsm_' + randomBytes(32).toString('base64url');
    this.db.prepare(`
      INSERT INTO api_keys (id, name, access, created_at, token_hash) VALUES (?, ?, ?, ?, ?)
    `).run(key.id, key.name, key.access, key.createdAt, tokenHash(token));
    return { key, token };
  }

  authenticate(rawToken: string): ApiKey | null {
    return this.db.prepare<ApiKey>(`
      SELECT ${metadataColumns} FROM api_keys WHERE token_hash = ?
    `).get(tokenHash(rawToken)) ?? null;
  }

  onRevoke(id: string, callback: () => void): () => void {
    const listeners = this.listeners.get(id) ?? new Set<() => void>();
    listeners.add(callback);
    this.listeners.set(id, listeners);
    return () => {
      if (listeners.delete(callback) && !listeners.size) this.listeners.delete(id);
    };
  }

  revoke(id: string): void {
    const { changes } = this.db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
    if (!changes) throw new NotFoundError(msg('things.api_key'));
    const listeners = this.listeners.get(id);
    this.listeners.delete(id);
    for (const callback of listeners ?? []) {
      try {
        callback();
      } catch {
        getLogger('auth').warn('Failed to close a stream after API key revocation');
      }
    }
  }
}
