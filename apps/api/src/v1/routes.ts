/**
 * `/api/v1` — contrato estável para clientes externos com token de API.
 * Contrato em `@fd/contracts` (`v1.ts`); uso e exemplos em `docs/api-v1.md`.
 */
import { Hono } from "hono";
import {
  addDays,
  idSchema,
  PERIOD_DEFAULT_DAYS,
  V1_MAX_EXCLUSION_RULES,
  v1CreateExclusionRuleBody,
  v1PositionQuery,
  v1SummaryQuery,
  v1TransactionsQuery,
  v1UpdateTransactionBody,
  v1UpdateTransactionsBody,
  type Period,
  type V1ExclusionRule,
} from "@fd/contracts";
import openapi from "@fd/contracts/openapi-v1.json";
import type { ExclusionRule } from "@fd/database";
import { accounts, exclusionRules } from "@fd/database/schema";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { requireApiToken, requireWriteScope } from "../auth/api-tokens";
import { currentUser } from "../auth/middleware";
import { todayInSaoPaulo } from "../domain/period";
import { editTransactions, type TransactionEdit } from "../domain/transaction-edits";
import type { AppEnv } from "../env";
import { badRequest, conflict, notFound } from "../http/errors";
import { jsonBody, queryParams, routeParams } from "../http/validate";
import { ledgerByIds, listLedger } from "./ledger";
import { loadCatalog, loadPosition } from "./position";
import { loadSummary } from "./summary";
import { normalizeWords } from "./text";

export const v1Routes = new Hono<AppEnv>();

const idParams = z.object({ id: idSchema });
/** Teto do período: limita linhas lidas no D1 e o tamanho de `byMonth`. */
const MAX_PERIOD_DAYS = 3660;

// O contrato é público (está no repositório); o resto exige token.
v1Routes.get("/openapi.json", (c) => c.json(openapi));

v1Routes.use("*", requireApiToken);
v1Routes.use("*", async (c, next) => {
  await next();
  // Dado financeiro: nenhum intermediário guarda.
  c.header("Cache-Control", "no-store");
});

function resolvePeriod(query: { date?: string; from?: string; to?: string }): Period {
  if (query.date !== undefined) {
    if (query.from !== undefined || query.to !== undefined) {
      throw badRequest("Use `date` ou `from`/`to`, não os dois");
    }
    return { from: query.date, to: query.date };
  }
  const to = query.to ?? todayInSaoPaulo();
  const from = query.from ?? addDays(to, -(PERIOD_DEFAULT_DAYS - 1));
  if (from > to) throw badRequest("`from` não pode ser posterior a `to`");
  if (addDays(from, MAX_PERIOD_DAYS) < to) throw badRequest("Período maior que 10 anos");
  return { from, to };
}

v1Routes.get("/catalog", async (c) =>
  c.json({ data: await loadCatalog(c.get("db"), currentUser(c).id) }),
);

v1Routes.get("/transactions", queryParams(v1TransactionsQuery), async (c) => {
  const query = c.req.valid("query");
  const { data, nextCursor } = await listLedger(
    c.get("db"),
    currentUser(c).id,
    { ...query, ...resolvePeriod(query) },
    query,
  );
  return c.json({ data, page: { nextCursor } });
});

v1Routes.patch(
  "/transactions",
  requireWriteScope,
  jsonBody(v1UpdateTransactionsBody),
  async (c) => {
    const edits: TransactionEdit[] = c.req.valid("json").updates;
    const db = c.get("db");
    const userId = currentUser(c).id;
    await editTransactions(db, userId, edits);
    return c.json({
      data: await ledgerByIds(
        db,
        userId,
        edits.map((edit) => edit.id),
      ),
    });
  },
);

v1Routes.patch(
  "/transactions/:id",
  requireWriteScope,
  routeParams(idParams),
  jsonBody(v1UpdateTransactionBody),
  async (c) => {
    const { id } = c.req.valid("param");
    const db = c.get("db");
    const userId = currentUser(c).id;
    await editTransactions(db, userId, [{ id, ...c.req.valid("json") }]);
    const [data] = await ledgerByIds(db, userId, [id]);
    if (!data) throw notFound("Transação não encontrada");
    return c.json({ data });
  },
);

v1Routes.get("/summary", queryParams(v1SummaryQuery), async (c) => {
  const query = c.req.valid("query");
  const data = await loadSummary(c.get("db"), currentUser(c).id, resolvePeriod(query), query);
  return c.json({ data });
});

v1Routes.get("/position", queryParams(v1PositionQuery), async (c) => {
  const data = await loadPosition(c.get("db"), currentUser(c).id, {
    ...c.req.valid("query"),
    today: todayInSaoPaulo(),
  });
  return c.json({ data });
});

function ruleDto(row: ExclusionRule): V1ExclusionRule {
  return {
    id: row.id,
    label: row.label,
    accountId: row.accountId,
    terms: row.terms,
    createdAt: row.createdAt,
  };
}

v1Routes.get("/exclusion-rules", async (c) => {
  const rows = await c
    .get("db")
    .select()
    .from(exclusionRules)
    .where(eq(exclusionRules.userId, currentUser(c).id))
    .orderBy(asc(exclusionRules.createdAt), asc(exclusionRules.id));
  return c.json({ data: rows.map(ruleDto) });
});

v1Routes.post(
  "/exclusion-rules",
  requireWriteScope,
  jsonBody(v1CreateExclusionRuleBody),
  async (c) => {
    const db = c.get("db");
    const userId = currentUser(c).id;
    const input = c.req.valid("json");

    const terms = input.text === undefined ? null : normalizeWords(input.text);
    // Sem palavra nenhuma ("---") a regra casaria com todo lançamento.
    if (terms?.length === 0) throw badRequest("`text` precisa ter ao menos uma palavra");
    if (input.accountId !== undefined) {
      const owned = await db.$count(
        accounts,
        and(eq(accounts.id, input.accountId), eq(accounts.userId, userId)),
      );
      if (owned === 0) throw badRequest("Conta inválida");
    }
    if (
      (await db.$count(exclusionRules, eq(exclusionRules.userId, userId))) >= V1_MAX_EXCLUSION_RULES
    ) {
      throw conflict(`Limite de ${V1_MAX_EXCLUSION_RULES} regras de exclusão`);
    }

    const row: ExclusionRule = {
      id: crypto.randomUUID(),
      userId,
      label: input.label,
      accountId: input.accountId ?? null,
      terms,
      createdAt: new Date().toISOString(),
    };
    await db.insert(exclusionRules).values(row);
    return c.json({ data: ruleDto(row) }, 201);
  },
);

v1Routes.delete("/exclusion-rules/:id", requireWriteScope, routeParams(idParams), async (c) => {
  const result = await c
    .get("db")
    .delete(exclusionRules)
    .where(
      and(
        eq(exclusionRules.id, c.req.valid("param").id),
        eq(exclusionRules.userId, currentUser(c).id),
      ),
    );
  if ((result.meta.changes ?? 0) === 0) throw notFound("Regra não encontrada");
  return c.json({ ok: true as const });
});
