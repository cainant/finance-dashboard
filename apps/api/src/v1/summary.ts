/**
 * `GET /api/v1/summary`. Receita e despesa seguem a regra dos indicadores do
 * Lumen (só `income`/`expense`); o recorte de status e exclusões é do chamador.
 *
 * O D1 agrupa por mês × categoria × grupo × conta (poucas centenas de linhas) e
 * o JS só dobra esses subtotais em cada quebra, então nenhuma quebra diverge do
 * total. São três consultas por request (o D1 Free permite 50).
 */
import type { V1Summary, V1SummaryQuery, V1Sums } from "@fd/contracts";
import type { Database } from "@fd/database";
import { sql } from "drizzle-orm";

import { enumerateBuckets } from "../domain/period";
import {
  exclusionCondition,
  ledgerCte,
  ledgerDto,
  selectLedger,
  type LedgerFilter,
  type LedgerRow,
} from "./ledger";
import { counterpartyGroupSql, maskSensitive, normalizedSql } from "./text";

interface CubeRow {
  month: string;
  categoryId: string | null;
  categoryName: string | null;
  groupId: string | null;
  groupName: string | null;
  accountId: string;
  accountName: string;
  accountType: V1Summary["byAccount"][number]["account"]["type"];
  institution: string | null;
  status: "posted" | "pending";
  isExcluded: number;
  incomeCents: number;
  expensesCents: number;
  transactionCount: number;
}

interface CounterpartyRow {
  name: string;
  incomeCents: number;
  expensesCents: number;
  transactionCount: number;
}

type Amounts = Pick<CubeRow, "incomeCents" | "expensesCents" | "transactionCount">;

const zero = (): V1Sums => ({
  incomeCents: 0,
  expensesCents: 0,
  resultCents: 0,
  transactionCount: 0,
});

function add(target: V1Sums, row: Amounts): void {
  target.incomeCents += Number(row.incomeCents);
  target.expensesCents += Number(row.expensesCents);
  target.resultCents = target.incomeCents - target.expensesCents;
  target.transactionCount += Number(row.transactionCount);
}

function total(rows: readonly Amounts[]): V1Sums {
  const sums = zero();
  for (const row of rows) add(sums, row);
  return sums;
}

/** Soma por chave; maior despesa primeiro, depois maior receita. */
function groupSums<T>(
  rows: readonly CubeRow[],
  key: (row: CubeRow) => string | null,
  label: (row: CubeRow) => T,
): Array<T & V1Sums> {
  const groups = new Map<string | null, T & V1Sums>();
  for (const row of rows) {
    const id = key(row);
    let group = groups.get(id);
    if (!group) {
      group = { ...label(row), ...zero() };
      groups.set(id, group);
    }
    add(group, row);
  }
  return [...groups.values()].sort(
    (a, b) => b.expensesCents - a.expensesCents || b.incomeCents - a.incomeCents,
  );
}

export async function loadSummary(
  db: Database,
  userId: string,
  period: { from: string; to: string },
  query: V1SummaryQuery,
): Promise<V1Summary> {
  const filter: LedgerFilter = {
    ...period,
    accountId: query.accountId,
    categoryId: query.categoryId,
    budgetGroupId: query.budgetGroupId,
    q: query.q,
  };
  const cte = ledgerCte(userId, filter);
  const incomeCents = sql`SUM(CASE WHEN l.type = 'income' THEN l.amount_cents ELSE 0 END)`;
  const expensesCents = sql`SUM(CASE WHEN l.type = 'expense' THEN -l.amount_cents ELSE 0 END)`;
  const inStatus = query.status === "all" ? sql`1 = 1` : sql`l.status = ${query.status}`;
  const included = sql`${inStatus} AND ${exclusionCondition(query.exclusions)}`;
  const name = counterpartyGroupSql(sql`l.description`, sql`l.merchant`);

  const [cube, topRows, counterparties] = await Promise.all([
    db.all<CubeRow>(sql`${cte}
      SELECT substr(l.date, 1, 7) AS month,
        l.category_id AS categoryId, c.name AS categoryName,
        l.group_id AS groupId, g.name AS groupName,
        a.id AS accountId, a.name AS accountName, a.type AS accountType,
        COALESCE(a.institution_name, i.name) AS institution,
        l.status, l.is_excluded AS isExcluded,
        ${incomeCents} AS incomeCents, ${expensesCents} AS expensesCents,
        COUNT(*) AS transactionCount
      FROM ledger l
      JOIN accounts a ON a.id = l.account_id
      JOIN connections cn ON cn.id = l.connection_id
      LEFT JOIN institutions i ON i.id = cn.institution_id
      LEFT JOIN categories c ON c.id = l.category_id
      LEFT JOIN budget_groups g ON g.id = l.group_id
      WHERE l.type IN ('income', 'expense')
      GROUP BY month, l.category_id, l.group_id, l.account_id, l.status, l.is_excluded`),
    db.all<LedgerRow>(
      selectLedger(
        cte,
        sql`WHERE l.type = 'expense' AND ${included}
          ORDER BY l.amount_cents, l.id LIMIT ${query.top}`,
      ),
    ),
    db.all<CounterpartyRow>(sql`${cte}
      SELECT MAX(${name}) AS name,
        ${incomeCents} AS incomeCents, ${expensesCents} AS expensesCents,
        COUNT(*) AS transactionCount
      FROM ledger l
      WHERE l.type IN ('income', 'expense') AND ${included}
      GROUP BY trim(${normalizedSql(name)})
      ORDER BY SUM(abs(l.amount_cents)) DESC, name
      LIMIT ${query.top}`),
  ]);

  const matchesMode = (row: CubeRow) =>
    query.exclusions === "ignore" || Boolean(row.isExcluded) === (query.exclusions === "only");
  const statusRows = cube.filter((row) => query.status === "all" || row.status === query.status);
  const rows = statusRows.filter(matchesMode);
  const totals = total(rows);
  const months = enumerateBuckets(period, "month").map((start) => start.slice(0, 7));
  const byMonth = new Map(
    groupSums(
      rows,
      (row) => row.month,
      (row) => ({ month: row.month }),
    ).map((row) => [row.month, row]),
  );

  return {
    period,
    status: query.status,
    exclusions: query.exclusions,
    totals,
    monthlyAverage: {
      months: months.length,
      incomeCents: Math.round(totals.incomeCents / months.length),
      expensesCents: Math.round(totals.expensesCents / months.length),
      resultCents: Math.round(totals.resultCents / months.length),
    },
    byMonth: months.map((month) => byMonth.get(month) ?? { month, ...zero() }),
    byCategory: groupSums(
      rows,
      (row) => row.categoryId,
      (row) => ({ categoryId: row.categoryId, name: row.categoryName ?? "Sem categoria" }),
    ),
    byBudgetGroup: groupSums(
      rows,
      (row) => row.groupId,
      (row) => ({ budgetGroupId: row.groupId, name: row.groupName ?? "Sem grupo" }),
    ),
    byAccount: groupSums(
      rows,
      (row) => row.accountId,
      (row) => ({
        account: {
          id: row.accountId,
          name: row.accountName,
          institution: row.institution,
          type: row.accountType,
        },
      }),
    ),
    topExpenses: topRows.map(ledgerDto),
    byCounterparty: counterparties.map((row) => ({
      name: maskSensitive(row.name),
      ...total([row]),
    })),
    leftOut: {
      excluded:
        query.exclusions === "apply"
          ? total(statusRows.filter((row) => Boolean(row.isExcluded)))
          : zero(),
      pending:
        query.status === "posted"
          ? total(cube.filter((row) => row.status === "pending" && matchesMode(row)))
          : zero(),
    },
  };
}
