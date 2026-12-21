/**
 * Faturas a vencer: as persistidas pelo sync (status != `paid`) mais a fatura
 * corrente **derivada** de cada cartão. O Pluggy/MeuPluggy devolve só faturas
 * fechadas em `/bills`; quando todas estão pagas, a fatura aberta (valor e
 * vencimento) não existiria em lugar nenhum. Ver `domain/bills.ts`.
 *
 * Usado por `GET /api/bills/upcoming` e `GET /api/v1/position`.
 */
import { addDays, type UpcomingBill } from "@fd/contracts";
import type { Database } from "@fd/database";
import { accounts, bills, creditCards } from "@fd/database/schema";
import { and, asc, eq, gte, lte, ne } from "drizzle-orm";

import { derivedOpenBillRow } from "./bills";
import { upcomingBillDto } from "./dto";
import { loadOpenBillCards } from "./open-bill-cards";

export async function loadUpcomingBills(
  db: Database,
  userId: string,
  { days, limit, today }: { days: number; limit: number; today: string },
): Promise<UpcomingBill[]> {
  const horizon = addDays(today, days);
  // Inclui atrasadas recentes (daysUntilDue negativo, como no contrato).
  const floor = addDays(today, -90);

  const [rows, cardRows] = await Promise.all([
    db
      .select({
        bill: bills,
        accountName: accounts.name,
        brand: creditCards.brand,
      })
      .from(bills)
      .innerJoin(accounts, eq(accounts.id, bills.accountId))
      .leftJoin(creditCards, eq(creditCards.accountId, bills.accountId))
      .where(
        and(
          eq(accounts.userId, userId),
          ne(bills.status, "paid"),
          gte(bills.dueDate, floor),
          lte(bills.dueDate, horizon),
        ),
      )
      .orderBy(asc(bills.dueDate))
      .limit(limit),
    // Agregados por cartão em subconsultas: 2 queries por request (D1 Free).
    loadOpenBillCards(db, userId),
  ]);

  const data: UpcomingBill[] = rows.map((row) =>
    upcomingBillDto({ ...row.bill, accountName: row.accountName, brand: row.brand }, today),
  );

  for (const card of cardRows) {
    const derived = derivedOpenBillRow(card, today);
    if (derived === null || derived.dueDate > horizon) continue;

    data.push({
      ...upcomingBillDto({ ...derived, accountName: card.accountName, brand: card.brand }, today),
      estimated: true,
    });
  }

  return data
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id))
    .slice(0, limit);
}
