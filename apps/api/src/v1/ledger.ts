/**
 * Leitura dos lançamentos na API v1.
 *
 * Uma CTE (`ledger`) resolve tudo que lista e resumo compartilham: recorte,
 * grupo de metas efetivo e exclusão. A exclusão é calculada na consulta, não
 * gravada: criar ou apagar uma regra vale na hora para o histórico inteiro e
 * para o que o sync trouxer depois.
 *
 * Precedência: `transactions.excluded_override` > `exclusion_rules` > incluído.
 */
import {
  V1_NONE,
  type TransactionSort,
  type TransactionStatus,
  type TransactionType,
  type V1ExclusionMode,
  type V1Transaction,
} from "@fd/contracts";
import type { Database } from "@fd/database";
import { sql, type SQL } from "drizzle-orm";

import { decodeCursor, encodeCursor } from "../domain/cursor";
import { badRequest } from "../http/errors";
import { counterpartySql, maskSensitive, normalizeWords, normalizedSql } from "./text";

export interface LedgerFilter {
  from?: string;
  to?: string;
  /** Só estes ids (sem período). */
  ids?: readonly string[];
  accountId?: string;
  /** `none` = sem categoria. */
  categoryId?: string;
  /** Grupo efetivo; `none` = sem grupo. */
  budgetGroupId?: string;
  q?: string;
  type?: TransactionType;
  status?: TransactionStatus;
}

function equalsOrNone(column: SQL, value: string): SQL {
  return value === V1_NONE ? sql`${column} IS NULL` : sql`${column} = ${value}`;
}

/**
 * `WITH ... ledger AS (...)`. `MATERIALIZED` evita que o SQLite reavalie a
 * normalização do texto (dezenas de `replace`) a cada regra e palavra.
 */
export function ledgerCte(userId: string, filter: LedgerFilter): SQL {
  const group = sql`COALESCE(t.budget_group_id, bcg.group_id)`;
  const where: SQL[] = [sql`t.user_id = ${userId}`];
  if (filter.from) where.push(sql`t.date >= ${filter.from}`);
  if (filter.to) where.push(sql`t.date <= ${filter.to}`);
  if (filter.ids) {
    // `json_each` em vez de `IN (?, ?…)`: o D1 aceita 100 parâmetros por consulta.
    where.push(sql`t.id IN (SELECT value FROM json_each(${JSON.stringify(filter.ids)}))`);
  }
  if (filter.accountId) where.push(sql`t.account_id = ${filter.accountId}`);
  if (filter.categoryId) where.push(equalsOrNone(sql`t.category_id`, filter.categoryId));
  if (filter.budgetGroupId) where.push(equalsOrNone(group, filter.budgetGroupId));
  if (filter.type) where.push(sql`t.type = ${filter.type}`);
  if (filter.status) where.push(sql`t.status = ${filter.status}`);

  const terms = filter.q ? normalizeWords(filter.q) : [];
  const search =
    terms.length === 0
      ? sql``
      : sql`WHERE NOT EXISTS (
          SELECT 1 FROM json_each(${JSON.stringify(terms)}) term WHERE instr(b.words, term.value) = 0
        )`;

  return sql`WITH base AS MATERIALIZED (
      SELECT t.*, ${group} AS group_id,
        ' ' || ${normalizedSql(sql`t.description || ' ' || COALESCE(t.merchant, '')`)} || ' ' AS words
      FROM transactions t
      LEFT JOIN budget_category_groups bcg
        ON bcg.user_id = t.user_id AND bcg.category_id = t.category_id
      WHERE ${sql.join(where, sql` AND `)}
    ),
    matched AS MATERIALIZED (
      SELECT b.*, (
        SELECT r.id FROM exclusion_rules r
         WHERE r.user_id = b.user_id
           AND (r.account_id = b.account_id
             OR (r.terms_json IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM json_each(r.terms_json) term
                WHERE instr(b.words, ' ' || term.value || ' ') = 0)))
         ORDER BY r.created_at, r.id
         LIMIT 1
      ) AS rule_id
      FROM base b
      ${search}
    ),
    ledger AS MATERIALIZED (
      SELECT m.*, COALESCE(m.excluded_override, m.rule_id IS NOT NULL) AS is_excluded
      FROM matched m
    )`;
}

/** Condição sobre `ledger l` para o modo de exclusão. */
export function exclusionCondition(mode: V1ExclusionMode): SQL {
  if (mode === "ignore") return sql`1 = 1`;
  return mode === "apply" ? sql`l.is_excluded = 0` : sql`l.is_excluded = 1`;
}

interface LedgerRow {
  id: string;
  date: string;
  description: string;
  counterparty: string | null;
  amountCents: number;
  type: TransactionType;
  status: TransactionStatus;
  accountId: string;
  accountName: string;
  accountType: V1Transaction["account"]["type"];
  institution: string | null;
  categoryId: string | null;
  categoryName: string | null;
  groupId: string | null;
  groupName: string | null;
  groupOverride: string | null;
  installmentNumber: number | null;
  totalInstallments: number | null;
  excludedOverride: number | null;
  isExcluded: number;
  ruleId: string | null;
}

/** `SELECT` completo de um lançamento a partir de `ledger l`. */
export function selectLedger(cte: SQL, tail: SQL): SQL {
  return sql`${cte}
    SELECT l.id, l.date, l.description,
      ${counterpartySql(sql`l.description`, sql`l.merchant`)} AS counterparty,
      l.amount_cents AS amountCents, l.type, l.status,
      a.id AS accountId, a.name AS accountName, a.type AS accountType,
      COALESCE(a.institution_name, i.name) AS institution,
      c.id AS categoryId, c.name AS categoryName,
      g.id AS groupId, g.name AS groupName, l.budget_group_id AS groupOverride,
      l.installment_number AS installmentNumber, l.total_installments AS totalInstallments,
      l.excluded_override AS excludedOverride, l.is_excluded AS isExcluded, l.rule_id AS ruleId
    FROM ledger l
    JOIN accounts a ON a.id = l.account_id
    JOIN connections cn ON cn.id = l.connection_id
    LEFT JOIN institutions i ON i.id = cn.institution_id
    LEFT JOIN categories c ON c.id = l.category_id
    LEFT JOIN budget_groups g ON g.id = l.group_id
    ${tail}`;
}

export function ledgerDto(row: LedgerRow): V1Transaction {
  const manual = row.excludedOverride !== null;
  return {
    id: row.id,
    date: row.date,
    description: maskSensitive(row.description),
    counterparty: row.counterparty === null ? null : maskSensitive(row.counterparty),
    amountCents: Number(row.amountCents),
    type: row.type,
    status: row.status,
    isTransfer: row.type === "transfer",
    account: {
      id: row.accountId,
      name: row.accountName,
      institution: row.institution,
      type: row.accountType,
    },
    category: row.categoryId === null ? null : { id: row.categoryId, name: row.categoryName ?? "" },
    budgetGroup:
      row.groupId === null
        ? null
        : {
            id: row.groupId,
            name: row.groupName ?? "",
            source: row.groupOverride === null ? "category" : "transaction",
          },
    installment:
      row.installmentNumber === null
        ? null
        : { number: row.installmentNumber, total: row.totalInstallments },
    excluded: Boolean(row.isExcluded),
    exclusion:
      manual || row.ruleId !== null
        ? {
            source: manual ? "transaction" : "rule",
            ruleId: manual ? null : row.ruleId,
          }
        : null,
  };
}

const SORTS: Record<TransactionSort, { column: SQL; field: "date" | "amount"; desc: boolean }> = {
  date_desc: { column: sql`l.date`, field: "date", desc: true },
  date_asc: { column: sql`l.date`, field: "date", desc: false },
  amount_desc: { column: sql`l.amount_cents`, field: "amount", desc: true },
  amount_asc: { column: sql`l.amount_cents`, field: "amount", desc: false },
};

export async function listLedger(
  db: Database,
  userId: string,
  filter: LedgerFilter,
  page: { exclusions: V1ExclusionMode; sort: TransactionSort; limit: number; cursor?: string },
): Promise<{ data: V1Transaction[]; nextCursor: string | null }> {
  const { column, field, desc } = SORTS[page.sort];
  const conditions = [exclusionCondition(page.exclusions)];

  if (page.cursor) {
    const cursor = decodeCursor(page.cursor);
    const value = cursor?.[field];
    if (!cursor || value === undefined) throw badRequest("Cursor inválido");
    if (cursor.sort !== page.sort) throw badRequest("Cursor pertence a outra ordenação");
    conditions.push(
      desc
        ? sql`(${column}, l.id) < (${value}, ${cursor.id})`
        : sql`(${column}, l.id) > (${value}, ${cursor.id})`,
    );
  }

  const direction = desc ? sql`DESC` : sql`ASC`;
  const rows = await db.all<LedgerRow>(
    selectLedger(
      ledgerCte(userId, filter),
      sql`WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY ${column} ${direction}, l.id ${direction}
        LIMIT ${page.limit + 1}`,
    ),
  );

  const pageRows = rows.slice(0, page.limit);
  const last = pageRows.at(-1);
  return {
    data: pageRows.map(ledgerDto),
    nextCursor:
      rows.length > page.limit && last
        ? encodeCursor({
            v: 1,
            sort: page.sort,
            id: last.id,
            ...(field === "date" ? { date: last.date } : { amount: Number(last.amountCents) }),
          })
        : null,
  };
}

/** Lançamentos por id, na ordem pedida. */
export async function ledgerByIds(
  db: Database,
  userId: string,
  ids: readonly string[],
): Promise<V1Transaction[]> {
  const rows = await db.all<LedgerRow>(selectLedger(ledgerCte(userId, { ids }), sql``));
  const byId = new Map(rows.map((row) => [row.id, ledgerDto(row)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export type { LedgerRow };
