import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Actor } from '@runner-next/core';
import type { Db } from './db.js';

export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message);
  }
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const SIGN_IN_CODE_MS = 10 * 60_000;

export interface Scoped { actor: Actor; jobScope: string | null; sessionScope: string | null }

export class TokenStore {
  constructor(private readonly db: Db) {}

  create(kind: 'user' | 'runner', subjectId: string, label: string): string {
    const plain = `rn_${kind[0]}_${randomBytes(24).toString('base64url')}`;
    this.db.prepare('INSERT INTO api_tokens (id, kind, subject_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), kind, subjectId, label, hash(plain), new Date().toISOString());
    return plain;
  }

  /** A token for one job's UI check session; its label is the operator who started the session. */
  createJobToken(jobId: string, operator: string): { token: string; tokenId: string } {
    const id = randomUUID();
    const token = `rn_j_${randomBytes(24).toString('base64url')}`;
    this.db.prepare('INSERT INTO api_tokens (id, kind, subject_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 'job', jobId, operator, hash(token), new Date().toISOString());
    return { token, tokenId: id };
  }

  /** A session's key (plan 66): it acts as the session's owner, and a new one ends the session's earlier key. */
  createSessionToken(sessionId: string, owner: string): string {
    this.revokeSession(sessionId);
    const token = `rn_s_${randomBytes(24).toString('base64url')}`;
    this.db.prepare('INSERT INTO api_tokens (id, kind, subject_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), 'session', sessionId, owner, hash(token), new Date().toISOString());
    return token;
  }

  revokeSession(sessionId: string): void {
    this.db.prepare("UPDATE api_tokens SET revoked_at = ? WHERE kind = 'session' AND subject_id = ? AND revoked_at IS NULL").run(new Date().toISOString(), sessionId);
  }

  /** The actor for any token kind; a job token acts for its operator, limited to its job; a session key for its owner, limited to its session. */
  resolveScoped(token: string): Scoped | null {
    const row = this.db.prepare('SELECT kind, subject_id, label FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL').get(hash(token)) as
      { kind: 'user' | 'runner' | 'job' | 'session'; subject_id: string; label: string } | undefined;
    if (!row) return null;
    if (row.kind === 'job') return { actor: { kind: 'user', id: `${row.label} (ui check)` }, jobScope: row.subject_id, sessionScope: null };
    if (row.kind === 'session') return { actor: { kind: 'user', id: row.label }, jobScope: null, sessionScope: row.subject_id };
    return { actor: { kind: row.kind, id: row.subject_id }, jobScope: null, sessionScope: null };
  }

  resolve(token: string): Actor | null {
    const r = this.resolveScoped(token);
    return r && r.jobScope === null && r.sessionScope === null ? r.actor : null;
  }

  /** A one-time code that signs a browser in as `subjectId` for the next ten minutes. */
  createSignInCode(subjectId: string, now: Date): string {
    const code = `rn_c_${randomBytes(24).toString('base64url')}`;
    this.db.prepare('INSERT INTO sign_in_codes (code_hash, subject_id, expires_at) VALUES (?, ?, ?)')
      .run(hash(code), subjectId, new Date(now.getTime() + SIGN_IN_CODE_MS).toISOString());
    return code;
  }

  /** Swaps a sign-in code for a user token, once. */
  redeemSignInCode(code: string, now: Date): string {
    const row = this.db.prepare('SELECT subject_id, expires_at, used_at FROM sign_in_codes WHERE code_hash = ?').get(hash(code)) as
      { subject_id: string; expires_at: string; used_at: string | null } | undefined;
    if (!row) throw new HttpError(401, 'this sign-in link is not one Runner Next made', 'sign_in_code_invalid');
    if (row.used_at) throw new HttpError(401, 'this sign-in link was already used; start Runner Next again for a new one', 'sign_in_code_used');
    if (Date.parse(row.expires_at) < now.getTime()) throw new HttpError(401, 'this sign-in link is more than ten minutes old; start Runner Next again for a new one', 'sign_in_code_expired');
    this.db.prepare('UPDATE sign_in_codes SET used_at = ? WHERE code_hash = ?').run(now.toISOString(), hash(code));
    return this.create('user', row.subject_id, `browser, ${now.toISOString().slice(0, 10)}`);
  }

  revoke(tokenId: string): void {
    this.db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), tokenId);
  }
}

export function authenticate(tokens: TokenStore, header: string | undefined): Actor {
  const r = authenticateScoped(tokens, header);
  if (r.jobScope !== null || r.sessionScope !== null) throw new HttpError(403, 'a job or session key can only use the MCP server', 'forbidden');
  return r.actor;
}

export function authenticateScoped(tokens: TokenStore, header: string | undefined): Scoped {
  const m = /^Bearer (\S+)$/.exec(header ?? '');
  const r = m ? tokens.resolveScoped(m[1]!) : null;
  if (!r) throw new HttpError(401, 'missing or invalid bearer token', 'unauthorized');
  return r;
}
