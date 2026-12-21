/**
 * Contrato público e estável de `/api/v1` — clientes externos com token.
 *
 * Separado dos DTOs do front de propósito: o front pode mudar os dele quando
 * quiser; aqui só entram campos novos (remover ou renomear exige `/api/v2`).
 * Objetos de entrada são estritos: parâmetro desconhecido é erro, para um filtro
 * digitado errado não virar uma resposta silenciosamente sem filtro.
 *
 * Os `.describe()` alimentam o OpenAPI (`v1-openapi.ts`).
 */
import { z } from "zod";

import { amountCentsSchema, idSchema, isoDateSchema, isoDateTimeSchema } from "./common";
import {
  accountTypeSchema,
  billStatusSchema,
  categoryKindSchema,
  investmentTypeSchema,
  transactionSortSchema,
  transactionStatusSchema,
  transactionTypeSchema,
} from "./enums";
import { isoMonthSchema } from "./entities/budget";

export const V1_PREFIX = "/api/v1" as const;

export const v1Routes = {
  openapi: `${V1_PREFIX}/openapi.json`,
  catalog: `${V1_PREFIX}/catalog`,
  transactions: `${V1_PREFIX}/transactions`,
  transaction: (id: string) => `${V1_PREFIX}/transactions/${encodeURIComponent(id)}`,
  summary: `${V1_PREFIX}/summary`,
  position: `${V1_PREFIX}/position`,
  exclusionRules: `${V1_PREFIX}/exclusion-rules`,
  exclusionRule: (id: string) => `${V1_PREFIX}/exclusion-rules/${encodeURIComponent(id)}`,
} as const;

/** Lançamentos por `PATCH` em lote. */
export const V1_MAX_BATCH = 100;
/** Regras de exclusão por usuário (cada uma é avaliada por lançamento). */
export const V1_MAX_EXCLUSION_RULES = 50;
/** Valor de `categoryId`/`budgetGroupId` que filtra "sem categoria"/"sem grupo". */
export const V1_NONE = "none";

const cents = (text: string) => amountCentsSchema.describe(`${text} Inteiro em centavos de BRL.`);

/* -------------------------------------------------------------------------- */
/* Filtros                                                                    */
/* -------------------------------------------------------------------------- */

export const V1_EXCLUSION_MODES = ["ignore", "apply", "only"] as const;
export const v1ExclusionModeSchema = z.enum(V1_EXCLUSION_MODES);
export type V1ExclusionMode = z.infer<typeof v1ExclusionModeSchema>;

const filterFields = {
  date: isoDateSchema.optional().describe("Um único dia. Não combina com `from`/`to`."),
  from: isoDateSchema
    .optional()
    .describe("Início do período, inclusivo. Padrão: 29 dias antes de `to`."),
  to: isoDateSchema
    .optional()
    .describe("Fim do período, inclusivo. Padrão: hoje em America/Sao_Paulo."),
  accountId: idSchema.optional().describe("Conta ou cartão (`catalog.accounts[].id`)."),
  categoryId: idSchema.optional().describe("Categoria, ou `none` para sem categoria."),
  budgetGroupId: idSchema.optional().describe("Grupo de metas efetivo, ou `none` para sem grupo."),
  q: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "Busca em descrição e estabelecimento. Todas as palavras precisam aparecer, em qualquer ordem, sem diferenciar acento ou maiúscula.",
    ),
} as const;

/** `GET /api/v1/transactions`. */
export const v1TransactionsQuery = z.strictObject({
  ...filterFields,
  type: transactionTypeSchema
    .optional()
    .describe("`income` = entrada, `expense` = saída, `transfer` = entre contas do titular."),
  status: transactionStatusSchema
    .optional()
    .describe("`posted` = efetivada, `pending` = pendente. Omitido = as duas."),
  exclusions: v1ExclusionModeSchema
    .default("ignore")
    .describe(
      "`ignore` = lista tudo, com `excluded` marcado; `apply` = esconde os excluídos; `only` = só os excluídos.",
    ),
  sort: transactionSortSchema
    .default("date_desc")
    .describe("`amount_asc` traz as maiores despesas primeiro (valores negativos)."),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).optional().describe("`page.nextCursor` da página anterior."),
});
export type V1TransactionsQuery = z.infer<typeof v1TransactionsQuery>;

/** `GET /api/v1/summary`. */
export const v1SummaryQuery = z.strictObject({
  ...filterFields,
  status: z
    .enum(["posted", "pending", "all"])
    .default("posted")
    .describe("Padrão `posted`, a mesma regra dos indicadores do Lumen."),
  exclusions: v1ExclusionModeSchema
    .default("apply")
    .describe("`apply` = tira os excluídos; `ignore` = soma tudo; `only` = soma só os excluídos."),
  top: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Itens em `topExpenses` e `byCounterparty`."),
});
export type V1SummaryQuery = z.infer<typeof v1SummaryQuery>;

/** `GET /api/v1/position`. */
export const v1PositionQuery = z.strictObject({
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(365)
    .default(45)
    .describe("Horizonte de vencimento das faturas, em dias."),
});
export type V1PositionQuery = z.infer<typeof v1PositionQuery>;

/* -------------------------------------------------------------------------- */
/* Transações                                                                 */
/* -------------------------------------------------------------------------- */

const accountRefSchema = z.object({
  id: idSchema,
  name: z.string(),
  institution: z.string().nullable(),
  type: accountTypeSchema,
});

export const v1TransactionSchema = z
  .object({
    id: idSchema.describe("Estável entre sincronizações."),
    date: isoDateSchema,
    description: z.string().describe("Texto do banco, com documentos e contas mascarados."),
    counterparty: z
      .string()
      .nullable()
      .describe("Pessoa ou estabelecimento, extraído da descrição. `null` se não identificado."),
    amountCents: cents("Negativo = saída, positivo = entrada."),
    type: transactionTypeSchema,
    status: transactionStatusSchema,
    isTransfer: z
      .boolean()
      .describe("Entre contas do titular ou pagamento de fatura: não é receita nem despesa."),
    account: accountRefSchema,
    category: z.object({ id: idSchema, name: z.string() }).nullable(),
    budgetGroup: z
      .object({
        id: idSchema,
        name: z.string(),
        source: z
          .enum(["transaction", "category"])
          .describe("`transaction` = exceção do lançamento; `category` = padrão da categoria."),
      })
      .nullable()
      .describe("Grupo de metas efetivo."),
    installment: z
      .object({ number: z.number().int(), total: z.number().int().nullable() })
      .nullable(),
    excluded: z.boolean().describe("Fora dos resumos com `exclusions=apply`."),
    exclusion: z
      .object({
        source: z
          .enum(["transaction", "rule"])
          .describe("Quem decidiu: marcação no lançamento ou regra."),
        ruleId: idSchema.nullable(),
      })
      .nullable()
      .describe("`null` quando não há marcação nem regra que case."),
  })
  .describe("Lançamento");
export type V1Transaction = z.infer<typeof v1TransactionSchema>;

export const v1TransactionsResponse = z.object({
  data: z.array(v1TransactionSchema),
  page: z.object({
    nextCursor: z.string().nullable().describe("`null` na última página."),
  }),
});
export type V1TransactionsResponse = z.infer<typeof v1TransactionsResponse>;

const editFields = {
  categoryId: idSchema
    .nullable()
    .optional()
    .describe("`null` remove a categoria. O sync não sobrescreve."),
  budgetGroupId: idSchema
    .nullable()
    .optional()
    .describe("`null` remove a exceção e volta ao grupo da categoria."),
  excluded: z
    .boolean()
    .nullable()
    .optional()
    .describe("`true` = excluir, `false` = incluir mesmo com regra, `null` = seguir as regras."),
} as const;

const hasEdit = (value: { categoryId?: unknown; budgetGroupId?: unknown; excluded?: unknown }) =>
  value.categoryId !== undefined ||
  value.budgetGroupId !== undefined ||
  value.excluded !== undefined;
const HAS_EDIT_MESSAGE = "informe ao menos `categoryId`, `budgetGroupId` ou `excluded`";

/** `PATCH /api/v1/transactions/:id`. Estrito: valor, data e conta são recusados. */
export const v1UpdateTransactionBody = z
  .strictObject(editFields)
  .refine(hasEdit, { message: HAS_EDIT_MESSAGE });
export type V1UpdateTransactionBody = z.infer<typeof v1UpdateTransactionBody>;

/** `PATCH /api/v1/transactions` (lote atômico). */
export const v1UpdateTransactionsBody = z.strictObject({
  updates: z
    .array(
      z
        .strictObject({ id: idSchema, ...editFields })
        .refine(hasEdit, { message: HAS_EDIT_MESSAGE }),
    )
    .min(1)
    .max(V1_MAX_BATCH)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
      message: "lançamento repetido",
    }),
});
export type V1UpdateTransactionsBody = z.infer<typeof v1UpdateTransactionsBody>;

export const v1TransactionResponse = z.object({ data: v1TransactionSchema });
export const v1UpdatedTransactionsResponse = z.object({ data: z.array(v1TransactionSchema) });

/* -------------------------------------------------------------------------- */
/* Resumo                                                                     */
/* -------------------------------------------------------------------------- */

const sumsFields = {
  incomeCents: cents("Receitas (positivo)."),
  expensesCents: cents("Despesas em módulo (positivo)."),
  resultCents: cents("Receitas menos despesas."),
} as const;
const countedSums = { ...sumsFields, transactionCount: z.number().int().nonnegative() } as const;

export const v1SumsSchema = z.object(countedSums);
export type V1Sums = z.infer<typeof v1SumsSchema>;

export const v1SummarySchema = z.object({
  period: z.object({ from: isoDateSchema, to: isoDateSchema }),
  status: z.enum(["posted", "pending", "all"]),
  exclusions: v1ExclusionModeSchema,
  totals: v1SumsSchema.describe("Só `income` e `expense`; transferências ficam fora."),
  monthlyAverage: z
    .object({ months: z.number().int().positive(), ...sumsFields })
    .describe("Totais divididos pelos meses do período; mês parcial conta como inteiro."),
  byMonth: z
    .array(z.object({ month: isoMonthSchema, ...countedSums }))
    .describe("Todos os meses do período, inclusive os zerados."),
  byCategory: z.array(
    z.object({ categoryId: idSchema.nullable(), name: z.string(), ...countedSums }),
  ),
  byBudgetGroup: z.array(
    z.object({ budgetGroupId: idSchema.nullable(), name: z.string(), ...countedSums }),
  ),
  byAccount: z.array(z.object({ account: accountRefSchema, ...countedSums })),
  topExpenses: z.array(v1TransactionSchema),
  byCounterparty: z
    .array(z.object({ name: z.string(), ...countedSums }))
    .describe("Maior volume primeiro (receitas + despesas)."),
  leftOut: z
    .object({
      excluded: v1SumsSchema.describe("Tirado pelas exclusões, no mesmo filtro e status."),
      pending: v1SumsSchema.describe(
        "Pendentes com o mesmo recorte de exclusões, quando `status=posted`.",
      ),
    })
    .describe("O que ficou de fora dos totais, para conferência."),
});
export type V1Summary = z.infer<typeof v1SummarySchema>;
export const v1SummaryResponse = z.object({ data: v1SummarySchema });

/* -------------------------------------------------------------------------- */
/* Posição                                                                    */
/* -------------------------------------------------------------------------- */

const excludedAccount = z
  .boolean()
  .describe("`true` quando uma regra de exclusão aponta para a conta (não é do titular).");

export const v1BillSchema = z.object({
  id: idSchema,
  dueDate: isoDateSchema,
  daysUntilDue: z.number().int().describe("Negativo quando já venceu."),
  closingDate: isoDateSchema.nullable(),
  totalCents: cents("Valor da fatura."),
  minimumPaymentCents: amountCentsSchema.nullable(),
  status: billStatusSchema,
  estimated: z
    .boolean()
    .describe("`true` = fatura ainda aberta, calculada pelos lançamentos; o valor pode subir."),
});
export type V1Bill = z.infer<typeof v1BillSchema>;

const positionTotals = z.object({
  cashCents: cents("Contas corrente, poupança e outras."),
  investmentsCents: cents("Investimentos."),
  cardDebtCents: cents("Saldo devedor dos cartões."),
  billsDueCents: cents("Faturas não pagas dentro do horizonte."),
});
export type V1PositionTotals = z.infer<typeof positionTotals>;

export const v1PositionSchema = z.object({
  asOf: isoDateSchema.describe("Hoje em America/Sao_Paulo."),
  accounts: z.array(
    accountRefSchema.extend({
      balanceCents: cents("Saldo."),
      availableCents: amountCentsSchema.nullable(),
      updatedAt: isoDateTimeSchema.describe("Última atualização do saldo."),
      excluded: excludedAccount,
    }),
  ),
  investments: z.array(
    z.object({
      id: idSchema,
      name: z.string(),
      institution: z.string().nullable(),
      type: investmentTypeSchema,
      balanceCents: cents("Valor atual."),
      updatedAt: isoDateTimeSchema,
    }),
  ),
  cards: z.array(
    accountRefSchema.extend({
      debtCents: cents("Saldo devedor, inclui parcelas quando o banco as informa."),
      limitCents: amountCentsSchema.nullable(),
      availableLimitCents: amountCentsSchema.nullable(),
      dueDay: z.number().int().nullable(),
      updatedAt: isoDateTimeSchema,
      excluded: excludedAccount,
      bills: z.array(v1BillSchema).describe("Não pagas, da mais próxima à mais distante."),
    }),
  ),
  totals: z.object({
    own: positionTotals.describe("Contas e cartões do titular."),
    excluded: positionTotals.describe("Contas e cartões excluídos por regra."),
  }),
});
export type V1Position = z.infer<typeof v1PositionSchema>;
export const v1PositionResponse = z.object({ data: v1PositionSchema });

/* -------------------------------------------------------------------------- */
/* Catálogo                                                                   */
/* -------------------------------------------------------------------------- */

export const v1CatalogSchema = z.object({
  accounts: z.array(accountRefSchema.extend({ excluded: excludedAccount })),
  categories: z.array(
    z.object({
      id: idSchema,
      name: z.string(),
      kind: categoryKindSchema,
      budgetGroupId: idSchema.nullable().describe("Grupo de metas padrão da categoria."),
    }),
  ),
  budgetGroups: z.array(z.object({ id: idSchema, name: z.string() })),
});
export type V1Catalog = z.infer<typeof v1CatalogSchema>;
export const v1CatalogResponse = z.object({ data: v1CatalogSchema });

/* -------------------------------------------------------------------------- */
/* Regras de exclusão                                                         */
/* -------------------------------------------------------------------------- */

export const v1ExclusionRuleSchema = z.object({
  id: idSchema,
  label: z.string(),
  accountId: idSchema.nullable(),
  terms: z.array(z.string()).nullable().describe("Palavras normalizadas da regra de texto."),
  createdAt: isoDateTimeSchema,
});
export type V1ExclusionRule = z.infer<typeof v1ExclusionRuleSchema>;

/** `POST /api/v1/exclusion-rules`: exatamente um alvo. */
export const v1CreateExclusionRuleBody = z
  .strictObject({
    label: z.string().trim().min(1).max(80).describe("Por que está fora."),
    accountId: idSchema.optional().describe("Exclui a conta ou o cartão inteiro."),
    text: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(
        "Exclui lançamentos cuja descrição ou estabelecimento contenha todas estas palavras inteiras, em qualquer ordem.",
      ),
  })
  .refine((value) => (value.accountId === undefined) !== (value.text === undefined), {
    message: "informe `accountId` ou `text`, só um deles",
  });
export type V1CreateExclusionRuleBody = z.infer<typeof v1CreateExclusionRuleBody>;

export const v1ExclusionRulesResponse = z.object({ data: z.array(v1ExclusionRuleSchema) });
export const v1ExclusionRuleResponse = z.object({ data: v1ExclusionRuleSchema });
