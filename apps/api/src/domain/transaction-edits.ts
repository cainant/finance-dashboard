/**
 * Edições do usuário num lançamento: categoria, notas, exceção do grupo de metas
 * e exclusão. Compartilhado pelo front (`PATCH /api/transactions/:id`) e pela v1.
 *
 * Só escreve colunas que o sync preserva; valor, data e conta não passam por aqui.
 */
import type { Database } from "@fd/database";
import { budgetGroups, categories, transactions } from "@fd/database/schema";
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { AppError, badRequest } from "../http/errors";

export interface TransactionEdit {
  id: string;
  categoryId?: string | null;
  notes?: string | null;
  budgetGroupId?: string | null;
  /** `null` = volta a seguir as regras de exclusão. */
  excluded?: boolean | null;
}

/** `coluna IN (ids)` com um parâmetro só (o D1 aceita 100 por consulta). */
function inIds(column: AnySQLiteColumn, ids: readonly string[]): SQL {
  return sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
}

const present = (values: ReadonlyArray<string | null | undefined>): string[] => [
  ...new Set(values.filter((value): value is string => typeof value === "string")),
];

/**
 * Valida tudo antes de escrever e grava num `batch` (transação do D1): ou o lote
 * inteiro entra, ou nada muda. `details.ids` aponta os itens com problema.
 */
export async function editTransactions(
  db: Database,
  userId: string,
  edits: readonly TransactionEdit[],
): Promise<void> {
  const ids = edits.map((edit) => edit.id);
  const categoryIds = present(edits.map((edit) => edit.categoryId));
  const groupIds = present(edits.map((edit) => edit.budgetGroupId));

  const [foundTransactions, foundCategories, foundGroups] = await db.batch([
    db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), inIds(transactions.id, ids))),
    db
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          inIds(categories.id, categoryIds),
          or(isNull(categories.userId), eq(categories.userId, userId)),
        ),
      ),
    db
      .select({ id: budgetGroups.id })
      .from(budgetGroups)
      .where(and(eq(budgetGroups.userId, userId), inIds(budgetGroups.id, groupIds))),
  ]);

  const missing = (wanted: readonly string[], found: ReadonlyArray<{ id: string }>) => {
    const known = new Set(found.map((row) => row.id));
    return wanted.filter((id) => !known.has(id));
  };
  const unknownIds = missing(ids, foundTransactions);
  if (unknownIds.length > 0) {
    throw new AppError(404, "not_found", "Transação não encontrada", { ids: unknownIds });
  }
  const unknownCategories = missing(categoryIds, foundCategories);
  if (unknownCategories.length > 0) {
    throw badRequest("Categoria inválida", { ids: unknownCategories });
  }
  const unknownGroups = missing(groupIds, foundGroups);
  if (unknownGroups.length > 0) {
    throw badRequest("Grupo de metas inválido", { ids: unknownGroups });
  }

  const updatedAt = new Date().toISOString();
  const [first, ...rest] = edits.map((edit) => {
    const changes: Partial<typeof transactions.$inferInsert> = { updatedAt };
    if (edit.categoryId !== undefined) {
      changes.categoryId = edit.categoryId;
      // Marca como edição manual: o sync não sobrescreve mais esta categoria.
      changes.categorySource = "user";
    }
    if (edit.notes !== undefined) changes.notes = edit.notes;
    if (edit.budgetGroupId !== undefined) changes.budgetGroupId = edit.budgetGroupId;
    if (edit.excluded !== undefined) changes.excludedOverride = edit.excluded;
    return db
      .update(transactions)
      .set(changes)
      .where(and(eq(transactions.id, edit.id), eq(transactions.userId, userId)));
  });
  if (first) await db.batch([first, ...rest]);
}
