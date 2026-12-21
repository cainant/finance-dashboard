import { z } from "zod";

import { idSchema, isoDateTimeSchema } from "../common";

/** Permissão de um token de `/api/v1`. `read_write` inclui a leitura. */
export const API_TOKEN_SCOPES = ["read", "read_write"] as const;
export const apiTokenScopeSchema = z.enum(API_TOKEN_SCOPES);
export type ApiTokenScope = z.infer<typeof apiTokenScopeSchema>;

/** Validades oferecidas, em dias (`null` = sem validade). */
export const API_TOKEN_MAX_DAYS = 3650;
/** Tokens ativos por usuário. */
export const API_TOKEN_MAX_PER_USER = 10;

/** Token de cliente externo. O valor do token nunca é devolvido depois de criado. */
export const apiTokenSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  /** Últimos caracteres do token, para reconhecê-lo na lista. */
  tokenHint: z.string(),
  scope: apiTokenScopeSchema,
  expiresAt: isoDateTimeSchema.nullable(),
  /** Atualizado no máximo uma vez por hora. */
  lastUsedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

/** `POST /api/api-tokens`. */
export const createApiTokenBody = z.object({
  name: z.string().trim().min(1).max(60),
  scope: apiTokenScopeSchema.default("read"),
  /** Dias até expirar; `null` = sem validade. */
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS).nullable().default(365),
});
export type CreateApiTokenBody = z.input<typeof createApiTokenBody>;

/** `GET /api/api-tokens`. */
export const apiTokensResponse = z.object({ data: z.array(apiTokenSchema) });
export type ApiTokensResponse = z.infer<typeof apiTokensResponse>;

/** `POST /api/api-tokens`: `token` só existe nesta resposta. */
export const createdApiTokenResponse = z.object({ data: apiTokenSchema, token: z.string().min(1) });
export type CreatedApiTokenResponse = z.infer<typeof createdApiTokenResponse>;
