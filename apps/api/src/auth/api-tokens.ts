/**
 * Tokens de cliente externo para `/api/v1`.
 *
 * Mesmo desenho das sessões: 32 bytes aleatórios para o cliente, só o SHA-256
 * no banco. O token vai no header `Authorization: Bearer`, nunca em cookie nem
 * query string, e só vale em `/api/v1` (as rotas do front continuam só com sessão).
 */
import type { ApiToken, ApiTokenScope } from "@fd/contracts";
import type { ApiToken as ApiTokenRow, Database } from "@fd/database";
import { apiTokens, users } from "@fd/database/schema";
import { and, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";

import type { AppEnv } from "../env";
import { AppError, unauthorized } from "../http/errors";
import { generateSessionToken, hashSessionToken, toApiUser } from "./sessions";

/** Prefixo fixo: identifica o token em varreduras de segredo vazado. */
export const API_TOKEN_PREFIX = "lumen_";
const TOKEN_PATTERN = /^lumen_[A-Za-z0-9_-]{43}$/;
/** Granularidade do "último uso": evita uma escrita no D1 por request. */
const LAST_USED_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export function apiTokenDto(row: ApiTokenRow): ApiToken {
  return {
    id: row.id,
    name: row.name,
    tokenHint: row.tokenHint,
    scope: row.scope,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

export async function createApiToken(
  db: Database,
  userId: string,
  input: { name: string; scope: ApiTokenScope; expiresInDays: number | null },
  now: Date = new Date(),
): Promise<{ token: string; row: ApiTokenRow }> {
  const token = `${API_TOKEN_PREFIX}${generateSessionToken()}`;
  const row: ApiTokenRow = {
    id: crypto.randomUUID(),
    userId,
    name: input.name,
    tokenHash: await hashSessionToken(token),
    tokenHint: token.slice(-4),
    scope: input.scope,
    expiresAt:
      input.expiresInDays === null
        ? null
        : new Date(now.getTime() + input.expiresInDays * DAY_MS).toISOString(),
    lastUsedAt: null,
    createdAt: now.toISOString(),
  };
  await db.insert(apiTokens).values(row);
  return { token, row };
}

/** Exige `Authorization: Bearer <token>` válido e popula `user` e `tokenScope`. */
export const requireApiToken = createMiddleware<AppEnv>(async (c, next) => {
  // Antes de qualquer erro: o 401 também precisa dizer como autenticar.
  c.header("WWW-Authenticate", 'Bearer realm="lumen"');
  const token = /^Bearer +(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (!token || !TOKEN_PATTERN.test(token)) {
    throw unauthorized("Token de API ausente ou inválido");
  }

  const db = c.get("db");
  const [record] = await db
    .select({ token: apiTokens, user: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, await hashSessionToken(token)))
    .limit(1);
  if (!record) throw unauthorized("Token de API ausente ou inválido");

  const now = new Date();
  const { expiresAt, lastUsedAt } = record.token;
  if (expiresAt !== null && expiresAt <= now.toISOString()) {
    throw unauthorized("Token de API expirado");
  }
  if (lastUsedAt === null || now.getTime() - Date.parse(lastUsedAt) >= LAST_USED_INTERVAL_MS) {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: now.toISOString() })
      .where(eq(apiTokens.id, record.token.id));
  }

  c.set("user", toApiUser(record.user));
  c.set("tokenScope", record.token.scope);
  c.header("WWW-Authenticate", undefined);
  await next();
});

/** Rotas de escrita da v1: o token precisa ser `read_write`. */
export const requireWriteScope = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("tokenScope") !== "read_write") {
    throw new AppError(403, "insufficient_scope", "Este token só permite leitura");
  }
  await next();
});

/** Revoga (apaga) um token do usuário. `false` quando não existe. */
export async function revokeApiToken(db: Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .delete(apiTokens)
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)));
  return (result.meta.changes ?? 0) > 0;
}
