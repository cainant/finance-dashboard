/**
 * OpenAPI 3.1 de `/api/v1`, montado a partir dos schemas Zod de `v1.ts`.
 *
 * Fora do `index.ts` de propósito: só o teste usa (`__tests__/v1-openapi.test.ts`)
 * para gerar `openapi-v1.json`, que a API serve pronto — montar o documento por
 * request gastaria os 10 ms de CPU do Workers Free. Regenerar:
 * `pnpm --filter @fd/contracts test -u`.
 */
import { z } from "zod";

import { apiErrorSchema } from "./common";
import {
  v1CatalogResponse,
  v1CreateExclusionRuleBody,
  v1ExclusionRuleResponse,
  v1ExclusionRulesResponse,
  v1PositionQuery,
  v1PositionResponse,
  V1_PREFIX,
  v1SummaryQuery,
  v1SummaryResponse,
  v1TransactionResponse,
  v1TransactionSchema,
  v1TransactionsQuery,
  v1TransactionsResponse,
  v1UpdatedTransactionsResponse,
  v1UpdateTransactionBody,
  v1UpdateTransactionsBody,
} from "./v1";
import { okResponse } from "./responses";

type Json = Record<string, unknown>;

const components = z.registry<{ id: string }>();
const named = {
  Error: apiErrorSchema,
  Transaction: v1TransactionSchema,
  TransactionsPage: v1TransactionsResponse,
  TransactionResponse: v1TransactionResponse,
  UpdatedTransactions: v1UpdatedTransactionsResponse,
  UpdateTransaction: v1UpdateTransactionBody,
  UpdateTransactions: v1UpdateTransactionsBody,
  Summary: v1SummaryResponse,
  Position: v1PositionResponse,
  Catalog: v1CatalogResponse,
  ExclusionRule: v1ExclusionRuleResponse,
  ExclusionRules: v1ExclusionRulesResponse,
  CreateExclusionRule: v1CreateExclusionRuleBody,
  Ok: okResponse,
} as const;
type ComponentName = keyof typeof named;
for (const [id, schema] of Object.entries(named)) components.add(schema, { id });

const ref = (name: ComponentName) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: ComponentName) => ({ "application/json": { schema: ref(name) } });

/** `format` já diz o formato; o regex de data do Zod só faria volume. */
const override = ({ jsonSchema }: { jsonSchema: { format?: string; pattern?: string } }) => {
  if (jsonSchema.format === "date" || jsonSchema.format === "date-time") delete jsonSchema.pattern;
};

function componentSchemas(): Json {
  const { schemas } = z.toJSONSchema(components, {
    uri: (id) => `#/components/schemas/${id}`,
    override,
  });
  return Object.fromEntries(
    Object.entries(schemas).map(([name, { $id: _id, $schema: _schema, ...schema }]) => [
      name,
      schema,
    ]),
  );
}

function queryParameters(schema: z.ZodObject): Json[] {
  const { properties = {} } = z.toJSONSchema(schema, { override });
  return Object.entries(properties).map(([name, property]) => {
    const { description, ...rest } = property as Json;
    return {
      name,
      in: "query",
      required: false,
      ...(description ? { description } : {}),
      schema: rest,
    };
  });
}

const ERRORS = {
  400: "Parâmetro ou corpo inválido (`validation_error` ou `bad_request`).",
  401: "Token ausente, inválido, revogado ou expirado (`unauthorized`).",
  403: "Token só de leitura em rota de escrita (`insufficient_scope`).",
  404: "Recurso inexistente (`not_found`).",
  409: "Limite de regras atingido (`conflict`).",
} as const;

function operation(input: {
  id: string;
  summary: string;
  description?: string;
  query?: z.ZodObject;
  pathId?: string;
  body?: ComponentName;
  ok: ComponentName;
  status?: number;
  errors: ReadonlyArray<keyof typeof ERRORS>;
}): Json {
  const parameters = [
    ...(input.pathId
      ? [
          {
            name: "id",
            in: "path",
            required: true,
            description: input.pathId,
            schema: { type: "string" },
          },
        ]
      : []),
    ...(input.query ? queryParameters(input.query) : []),
  ];
  return {
    operationId: input.id,
    summary: input.summary,
    ...(input.description ? { description: input.description } : {}),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(input.body ? { requestBody: { required: true, content: json(input.body) } } : {}),
    responses: {
      [input.status ?? 200]: { description: "OK", content: json(input.ok) },
      ...Object.fromEntries(
        input.errors.map((status) => [
          status,
          { description: ERRORS[status], content: json("Error") },
        ]),
      ),
    },
  };
}

export function buildV1OpenApi(): Json {
  return {
    openapi: "3.1.0",
    info: {
      title: "Lumen Finance API",
      version: "1.0.0",
      description:
        "API para clientes externos. Valores em centavos de BRL (inteiros), datas civis `YYYY-MM-DD`. Guia com exemplos: docs/api-v1.md.",
    },
    servers: [{ url: V1_PREFIX }],
    security: [{ apiToken: [] }],
    paths: {
      "/catalog": {
        get: operation({
          id: "getCatalog",
          summary: "Ids de contas, categorias e grupos de metas",
          ok: "Catalog",
          errors: [401],
        }),
      },
      "/transactions": {
        get: operation({
          id: "listTransactions",
          summary: "Lista lançamentos com filtros e paginação por cursor",
          query: v1TransactionsQuery,
          ok: "TransactionsPage",
          errors: [400, 401],
        }),
        patch: operation({
          id: "updateTransactions",
          summary: "Recategoriza vários lançamentos",
          description: "Atômico: se um item for inválido, nenhum é gravado.",
          body: "UpdateTransactions",
          ok: "UpdatedTransactions",
          errors: [400, 401, 403, 404],
        }),
      },
      "/transactions/{id}": {
        patch: operation({
          id: "updateTransaction",
          summary: "Altera categoria, grupo de metas ou exclusão de um lançamento",
          pathId: "Id do lançamento.",
          body: "UpdateTransaction",
          ok: "TransactionResponse",
          errors: [400, 401, 403, 404],
        }),
      },
      "/summary": {
        get: operation({
          id: "getSummary",
          summary: "Receitas, despesas, resultado e quebras do período",
          query: v1SummaryQuery,
          ok: "Summary",
          errors: [400, 401],
        }),
      },
      "/position": {
        get: operation({
          id: "getPosition",
          summary: "Saldos, investimentos, cartões e faturas a vencer",
          query: v1PositionQuery,
          ok: "Position",
          errors: [400, 401],
        }),
      },
      "/exclusion-rules": {
        get: operation({
          id: "listExclusionRules",
          summary: "Regras de exclusão",
          ok: "ExclusionRules",
          errors: [401],
        }),
        post: operation({
          id: "createExclusionRule",
          summary: "Cria uma regra de exclusão",
          description: "Vale na hora para o histórico inteiro e para os próximos lançamentos.",
          body: "CreateExclusionRule",
          ok: "ExclusionRule",
          status: 201,
          errors: [400, 401, 403, 409],
        }),
      },
      "/exclusion-rules/{id}": {
        delete: operation({
          id: "deleteExclusionRule",
          summary: "Apaga uma regra de exclusão",
          pathId: "Id da regra.",
          ok: "Ok",
          errors: [401, 403, 404],
        }),
      },
    },
    components: {
      securitySchemes: {
        apiToken: {
          type: "http",
          scheme: "bearer",
          description: "Token criado em Configurações › Acesso por API.",
        },
      },
      schemas: componentSchemas(),
    },
  };
}
