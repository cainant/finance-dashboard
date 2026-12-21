/** `GET/POST /api/api-tokens` e `DELETE /api/api-tokens/:id` (só com sessão do front). */
import { Hono } from "hono";
import {
  API_TOKEN_MAX_PER_USER,
  createApiTokenBody,
  idSchema,
  type ApiTokensResponse,
  type CreatedApiTokenResponse,
} from "@fd/contracts";
import { apiTokens } from "@fd/database/schema";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { apiTokenDto, createApiToken, revokeApiToken } from "../auth/api-tokens";
import { currentUser } from "../auth/middleware";
import type { AppEnv } from "../env";
import { conflict, notFound } from "../http/errors";
import { jsonBody, routeParams } from "../http/validate";

export const apiTokenRoutes = new Hono<AppEnv>();

apiTokenRoutes.get("/", async (c) => {
  const user = currentUser(c);
  const rows = await c
    .get("db")
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, user.id))
    .orderBy(desc(apiTokens.createdAt));
  const body: ApiTokensResponse = { data: rows.map(apiTokenDto) };
  return c.json(body);
});

apiTokenRoutes.post("/", jsonBody(createApiTokenBody), async (c) => {
  const user = currentUser(c);
  const db = c.get("db");
  if ((await db.$count(apiTokens, eq(apiTokens.userId, user.id))) >= API_TOKEN_MAX_PER_USER) {
    throw conflict(`Limite de ${API_TOKEN_MAX_PER_USER} tokens. Revogue um antes de criar outro.`);
  }

  const { token, row } = await createApiToken(db, user.id, c.req.valid("json"));
  const body: CreatedApiTokenResponse = { data: apiTokenDto(row), token };
  // A única resposta com o token em claro: nenhum cache pode guardá-la.
  c.header("Cache-Control", "no-store");
  return c.json(body, 201);
});

apiTokenRoutes.delete("/:id", routeParams(z.object({ id: idSchema })), async (c) => {
  const user = currentUser(c);
  if (!(await revokeApiToken(c.get("db"), user.id, c.req.valid("param").id))) {
    throw notFound("Token não encontrado");
  }
  return c.json({ ok: true as const });
});
