/** `GET /api/v1/position` e `GET /api/v1/catalog`: contas, cartões e cadastros. */
import type { V1Bill, V1Catalog, V1Position, V1PositionTotals } from "@fd/contracts";
import type { Database } from "@fd/database";
import {
  accounts,
  budgetCategoryGroups,
  budgetGroups,
  categories,
  connections,
  creditCards,
  institutions,
  investments,
} from "@fd/database/schema";
import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";

import { loadUpcomingBills } from "../domain/upcoming-bills";

/** Acima do que qualquer usuário tem de faturas não pagas no horizonte. */
const MAX_BILLS = 200;

function selectAccounts(db: Database, userId: string) {
  return db
    .select({
      account: accounts,
      card: creditCards,
      institution: sql<string | null>`COALESCE(${accounts.institutionName}, ${institutions.name})`,
      excluded: sql<number>`EXISTS (
        SELECT 1 FROM exclusion_rules r
         WHERE r.user_id = ${accounts.userId} AND r.account_id = ${accounts.id})`,
    })
    .from(accounts)
    .innerJoin(connections, eq(connections.id, accounts.connectionId))
    .leftJoin(institutions, eq(institutions.id, connections.institutionId))
    .leftJoin(creditCards, eq(creditCards.accountId, accounts.id))
    .where(eq(accounts.userId, userId))
    .orderBy(asc(accounts.type), asc(accounts.name), asc(accounts.id));
}

type AccountJoin = Awaited<ReturnType<typeof selectAccounts>>[number];

const accountRef = (row: AccountJoin) => ({
  id: row.account.id,
  name: row.account.name,
  institution: row.institution,
  type: row.account.type,
  excluded: Boolean(row.excluded),
});

export async function loadPosition(
  db: Database,
  userId: string,
  { days, today }: { days: number; today: string },
): Promise<V1Position> {
  const [accountRows, investmentRows, billRows] = await Promise.all([
    selectAccounts(db, userId),
    db
      .select({
        id: investments.id,
        name: investments.name,
        type: investments.type,
        institution: institutions.name,
        balanceCents: investments.balanceCents,
        updatedAt: investments.updatedAt,
      })
      .from(investments)
      .innerJoin(connections, eq(connections.id, investments.connectionId))
      .leftJoin(institutions, eq(institutions.id, connections.institutionId))
      .where(eq(investments.userId, userId))
      .orderBy(desc(investments.balanceCents), asc(investments.name)),
    loadUpcomingBills(db, userId, { days, today, limit: MAX_BILLS }),
  ]);

  const billsByCard = new Map<string, V1Bill[]>();
  for (const bill of billRows) {
    const list = billsByCard.get(bill.accountId) ?? [];
    list.push({
      id: bill.id,
      dueDate: bill.dueDate,
      daysUntilDue: bill.daysUntilDue,
      closingDate: bill.closingDate,
      totalCents: bill.totalCents,
      minimumPaymentCents: bill.minimumPaymentCents,
      status: bill.status,
      estimated: bill.estimated,
    });
    billsByCard.set(bill.accountId, list);
  }

  const zero = (): V1PositionTotals => ({
    cashCents: 0,
    investmentsCents: 0,
    cardDebtCents: 0,
    billsDueCents: 0,
  });
  const totals = { own: zero(), excluded: zero() };
  // Investimento não tem conta, então regra por conta não o alcança.
  for (const row of investmentRows) totals.own.investmentsCents += row.balanceCents;

  const position: V1Position = {
    asOf: today,
    accounts: [],
    investments: investmentRows,
    cards: [],
    totals,
  };
  for (const row of accountRows) {
    const { account, card } = row;
    const side = row.excluded ? totals.excluded : totals.own;
    if (account.type !== "credit_card") {
      side[account.type === "investment" ? "investmentsCents" : "cashCents"] +=
        account.balanceCents;
      position.accounts.push({
        ...accountRef(row),
        balanceCents: account.balanceCents,
        availableCents: account.availableCents,
        updatedAt: account.updatedAt,
      });
      continue;
    }

    const cardBills = billsByCard.get(account.id) ?? [];
    side.cardDebtCents += account.balanceCents;
    side.billsDueCents += cardBills.reduce((sum, bill) => sum + bill.totalCents, 0);
    position.cards.push({
      ...accountRef(row),
      debtCents: account.balanceCents,
      limitCents: card?.limitCents ?? null,
      availableLimitCents: card?.availableLimitCents ?? null,
      dueDay: card?.dueDay ?? null,
      updatedAt: account.updatedAt,
      bills: cardBills,
    });
  }
  return position;
}

export async function loadCatalog(db: Database, userId: string): Promise<V1Catalog> {
  const [accountRows, categoryRows, groupRows] = await db.batch([
    selectAccounts(db, userId),
    db
      .select({
        id: categories.id,
        name: categories.name,
        kind: categories.kind,
        budgetGroupId: budgetCategoryGroups.groupId,
      })
      .from(categories)
      .leftJoin(
        budgetCategoryGroups,
        and(
          eq(budgetCategoryGroups.categoryId, categories.id),
          eq(budgetCategoryGroups.userId, userId),
        ),
      )
      .where(or(isNull(categories.userId), eq(categories.userId, userId)))
      .orderBy(asc(categories.kind), asc(categories.name)),
    db
      .select({ id: budgetGroups.id, name: budgetGroups.name })
      .from(budgetGroups)
      .where(eq(budgetGroups.userId, userId))
      .orderBy(asc(budgetGroups.position), asc(budgetGroups.createdAt)),
  ]);

  return {
    accounts: accountRows.map(accountRef),
    categories: categoryRows,
    budgetGroups: groupRows,
  };
}
