/** `GET /api/bills/upcoming` e `GET /api/bills/:id/transactions`. */
import { Hono } from "hono";
import {
  idSchema,
  todayIsoDate,
  upcomingBillsQuery,
  type Transaction,
  type UpcomingBillsResponse,
} from "@fd/contracts";
import {
  accounts,
  bills,
  categories,
  connections,
  institutions,
  transactions,
} from "@fd/database/schema";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { currentUser } from "../auth/middleware";
import { transactionDto } from "../domain/dto";
import { loadUpcomingBills } from "../domain/upcoming-bills";
import type { AppEnv } from "../env";
import { notFound } from "../http/errors";
import { queryParams, routeParams } from "../http/validate";

export const billRoutes = new Hono<AppEnv>();

const idParams = z.object({ id: idSchema });

billRoutes.get("/upcoming", queryParams(upcomingBillsQuery), async (c) => {
  const user = currentUser(c);
  const body: UpcomingBillsResponse = {
    data: await loadUpcomingBills(c.get("db"), user.id, {
      ...c.req.valid("query"),
      today: todayIsoDate(),
    }),
  };

  return c.json(body);
});

billRoutes.get("/:id/transactions", routeParams(idParams), async (c) => {
  const user = currentUser(c);
  const { id } = c.req.valid("param");
  const db = c.get("db");

  const [bill] = await db
    .select({ id: bills.id })
    .from(bills)
    .innerJoin(accounts, eq(accounts.id, bills.accountId))
    .where(and(eq(bills.id, id), eq(accounts.userId, user.id)))
    .limit(1);
  if (!bill) throw notFound("Fatura não encontrada");

  const rows = await db
    .select({
      transaction: transactions,
      category: categories,
      account: accounts,
      provider: connections.provider,
      institution: institutions,
    })
    .from(transactions)
    .innerJoin(connections, eq(connections.id, transactions.connectionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(institutions, eq(institutions.id, connections.institutionId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(eq(transactions.billId, id), eq(transactions.userId, user.id)))
    .orderBy(desc(transactions.date), desc(transactions.id));

  const data: Transaction[] = rows.map((row) =>
    transactionDto(row.transaction, {
      category: row.category,
      account: {
        row: row.account,
        provider: row.provider as "demo" | "pluggy",
        institution: row.institution,
      },
    }),
  );

  return c.json({ data });
});
