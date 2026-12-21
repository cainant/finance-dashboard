/**
 * API v1 (`/api/v1`): token, filtros, exclusões, resumo, posição e escrita.
 * Nomes e valores fictícios.
 */
import {
  addDays,
  apiTokensResponse,
  createdApiTokenResponse,
  v1CatalogResponse,
  v1ExclusionRuleResponse,
  v1PositionResponse,
  v1SummaryResponse,
  v1TransactionResponse,
  v1TransactionsResponse,
  v1UpdatedTransactionsResponse,
  type V1Transaction,
} from "@fd/contracts";
import { apiTokens, budgetCategoryGroups, budgetGroups } from "@fd/database/schema";
import { SELF } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createApiToken } from "../src/auth/api-tokens";
import { todayInSaoPaulo } from "../src/domain/period";
import {
  createAccount,
  createBill,
  createCategory,
  createConnection,
  createCreditCard,
  createInvestment,
  createTransaction,
  readTransaction,
  type TransactionFixtureInput,
} from "./fixtures";
import {
  authedRequest,
  BASE_URL,
  createSessionCookie,
  createTestUser,
  db,
  resetDatabase,
} from "./helpers";

const YEAR = "from=2026-01-01&to=2026-12-20";

interface World {
  userId: string;
  token: string;
  connectionId: string;
  checking: string;
  card: string;
  motherCard: string;
  groceries: string;
  leisure: string;
  fixedGroup: string;
  funGroup: string;
}

let world: World;

function request(path: string, init: RequestInit & { token?: string | null } = {}) {
  const { token = world.token, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  if (rest.body) headers.set("content-type", "application/json");
  return SELF.fetch(`${BASE_URL}/api/v1${path}`, { ...rest, headers });
}

const send = (method: string, path: string, body: unknown, token?: string) =>
  request(path, { method, body: JSON.stringify(body), ...(token ? { token } : {}) });

async function list(query: string): Promise<V1Transaction[]> {
  const response = await request(`/transactions?${query}`);
  expect(response.status).toBe(200);
  return v1TransactionsResponse.parse(await response.json()).data;
}

async function summary(query: string) {
  const response = await request(`/summary?${query}`);
  expect(response.status).toBe(200);
  return v1SummaryResponse.parse(await response.json()).data;
}

const descriptions = (rows: V1Transaction[]) => rows.map((row) => row.description).sort();

function tx(
  input: Partial<TransactionFixtureInput> & { description: string; amountCents: number },
) {
  return createTransaction({
    userId: world.userId,
    accountId: world.checking,
    connectionId: world.connectionId,
    date: "2026-05-10",
    ...input,
  });
}

async function createRule(body: unknown) {
  const response = await send("POST", "/exclusion-rules", body);
  expect(response.status).toBe(201);
  return v1ExclusionRuleResponse.parse(await response.json()).data;
}

async function seedWorld(): Promise<World> {
  const user = await createTestUser();
  const connection = await createConnection({ userId: user.id, provider: "pluggy" });
  const base = { userId: user.id, connectionId: connection.id };
  const checking = await createAccount({ ...base, name: "Conta", balanceCents: 150_000 });
  const card = await createAccount({
    ...base,
    type: "credit_card",
    name: "Cartão próprio",
    balanceCents: 40_000,
    numberMasked: "4321",
  });
  const motherCard = await createAccount({
    ...base,
    type: "credit_card",
    name: "Cartão da mãe",
    balanceCents: 90_000,
  });
  const groceries = await createCategory({ userId: null, name: "Mercado", kind: "expense" });
  const leisure = await createCategory({ userId: user.id, name: "Lazer", kind: "expense" });
  const groups = await db
    .insert(budgetGroups)
    .values([
      { id: crypto.randomUUID(), userId: user.id, name: "Custos Fixos", color: "#000000" },
      { id: crypto.randomUUID(), userId: user.id, name: "Prazeres", color: "#ffffff" },
    ])
    .returning();
  await db
    .insert(budgetCategoryGroups)
    .values({ userId: user.id, categoryId: groceries.id, groupId: groups[0]!.id });
  const { token } = await createApiToken(db, user.id, {
    name: "teste",
    scope: "read_write",
    expiresInDays: null,
  });
  return {
    userId: user.id,
    token,
    connectionId: connection.id,
    checking: checking.id,
    card: card.id,
    motherCard: motherCard.id,
    groceries: groceries.id,
    leisure: leisure.id,
    fixedGroup: groups[0]!.id,
    funGroup: groups[1]!.id,
  };
}

beforeEach(async () => {
  await resetDatabase();
  world = await seedWorld();
});

describe("tokens de API", () => {
  it("cria com a sessão, mostra o token uma vez, lista sem ele e revoga", async () => {
    const { cookie } = await createSessionCookie(world.userId);
    const created = await authedRequest("/api/api-tokens", cookie, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Assistente", scope: "read", expiresInDays: 90 }),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { token, data } = createdApiTokenResponse.parse(await created.json());
    expect(token).toMatch(/^lumen_[\w-]{43}$/);
    expect(token.endsWith(data.tokenHint)).toBe(true);

    const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, data.id));
    expect(JSON.stringify(row)).not.toContain(token);

    const listed = await (await authedRequest("/api/api-tokens", cookie)).text();
    expect(listed).not.toContain(token);
    expect(listed).not.toContain(row!.tokenHash);
    expect(apiTokensResponse.parse(JSON.parse(listed)).data).toHaveLength(2);

    expect((await request("/catalog", { token })).status).toBe(200);
    const revoked = await authedRequest(`/api/api-tokens/${data.id}`, cookie, {
      method: "DELETE",
    });
    expect(revoked.status).toBe(200);
    expect((await request("/catalog", { token })).status).toBe(401);
  });

  it("não revoga o token de outro usuário", async () => {
    const [mine] = await db.select().from(apiTokens);
    const other = await createTestUser();
    const { cookie } = await createSessionCookie(other.id);
    const response = await authedRequest(`/api/api-tokens/${mine!.id}`, cookie, {
      method: "DELETE",
    });
    expect(response.status).toBe(404);
    expect((await request("/catalog")).status).toBe(200);
  });

  it("recusa sem token, token errado e token expirado, dizendo como autenticar", async () => {
    const expired = await createApiToken(
      db,
      world.userId,
      { name: "velho", scope: "read", expiresInDays: 1 },
      new Date("2026-01-01T00:00:00.000Z"),
    );
    for (const token of [null, "abc", `lumen_${"a".repeat(43)}`, expired.token]) {
      const response = await request("/transactions", { token });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("Bearer");
      expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
    }
    const valid = await request("/catalog");
    expect(valid.headers.get("www-authenticate")).toBeNull();
    expect(valid.headers.get("cache-control")).toBe("no-store");
  });

  it("não mistura as credenciais: cookie não abre a v1 e token não abre as rotas do front", async () => {
    const { cookie } = await createSessionCookie(world.userId);
    expect((await authedRequest("/api/v1/transactions", cookie)).status).toBe(401);

    const headers = { authorization: `Bearer ${world.token}`, "x-requested-with": "fetch" };
    for (const path of ["/api/transactions", "/api/api-tokens", "/api/connections"]) {
      expect((await SELF.fetch(`${BASE_URL}${path}`, { headers })).status).toBe(401);
    }
  });

  it("token só de leitura não escreve", async () => {
    const { token } = await createApiToken(db, world.userId, {
      name: "leitura",
      scope: "read",
      expiresInDays: null,
    });
    const row = await tx({ description: "MERCADO", amountCents: -1000 });
    expect((await request("/summary", { token })).status).toBe(200);
    const attempts = [
      send("PATCH", `/transactions/${row.id}`, { categoryId: world.leisure }, token),
      send("PATCH", "/transactions", { updates: [{ id: row.id, excluded: true }] }, token),
      send("POST", "/exclusion-rules", { label: "x", text: "x" }, token),
      request("/exclusion-rules/x", { method: "DELETE", token }),
    ];
    for (const response of await Promise.all(attempts)) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "insufficient_scope" } });
    }
    expect((await readTransaction(row.id))!.categoryId).toBeNull();
  });

  it("não escreve o token nem a busca nos logs", async () => {
    const lines: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((line: unknown) => {
        lines.push(String(line));
      }),
    );
    await request("/transactions?q=segredo");
    await request("/transactions?date=invalida");
    spies.forEach((spy) => spy.mockRestore());
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(world.token);
    expect(lines.join("\n")).not.toContain("segredo");
  });

  it("serve o OpenAPI sem token", async () => {
    const response = await request("/openapi.json", { token: null });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ openapi: "3.1.0" });
  });
});

describe("GET /api/v1/transactions", () => {
  it("devolve o lançamento tratado, sem número de conta nem documento", async () => {
    await tx({
      description: "Pix enviado - 123.456.789-00 Maria Exemplo",
      amountCents: -2500,
      categoryId: world.groceries,
      accountId: world.card,
    });
    const text = await (await request("/transactions?date=2026-05-10")).text();
    expect(text).not.toContain("123.456");
    expect(text).not.toContain("4321");
    const { data } = v1TransactionsResponse.parse(JSON.parse(text));
    expect(data).toEqual([
      {
        id: expect.any(String),
        date: "2026-05-10",
        description: "Pix enviado - ••• Maria Exemplo",
        counterparty: "••• Maria Exemplo",
        amountCents: -2500,
        type: "expense",
        status: "posted",
        isTransfer: false,
        account: {
          id: world.card,
          name: "Cartão próprio",
          institution: null,
          type: "credit_card",
        },
        category: { id: world.groceries, name: "Mercado" },
        budgetGroup: { id: world.fixedGroup, name: "Custos Fixos", source: "category" },
        installment: null,
        excluded: false,
        exclusion: null,
      },
    ]);
  });

  it("filtra por período, tipo, status, conta, categoria, grupo e busca", async () => {
    await tx({ description: "Mercado São João", amountCents: -100, categoryId: world.groceries });
    await tx({ description: "Salário", amountCents: 900, date: "2026-05-11" });
    await tx({ description: "Cinema", amountCents: -200, status: "pending" });
    await tx({ description: "Entre contas", amountCents: -300, type: "transfer" });
    await tx({ description: "Padaria", amountCents: -400, accountId: world.card });
    const dinner = await tx({
      description: "Jantar",
      amountCents: -500,
      categoryId: world.groceries,
    });
    await send("PATCH", `/transactions/${dinner.id}`, { budgetGroupId: world.funGroup });

    const may = "from=2026-05-01&to=2026-05-31";
    expect(descriptions(await list("date=2026-05-11"))).toEqual(["Salário"]);
    expect(await list("from=2026-06-01&to=2026-06-30")).toEqual([]);
    expect(descriptions(await list(`${may}&type=income`))).toEqual(["Salário"]);
    expect((await list(`${may}&type=transfer`)).map((row) => row.isTransfer)).toEqual([true]);
    expect(descriptions(await list(`${may}&status=pending`))).toEqual(["Cinema"]);
    expect(descriptions(await list(`${may}&accountId=${world.card}`))).toEqual(["Padaria"]);
    expect(descriptions(await list(`${may}&categoryId=${world.groceries}`))).toEqual([
      "Jantar",
      "Mercado São João",
    ]);
    expect(await list(`${may}&categoryId=none`)).toHaveLength(4);
    // Grupo efetivo: a exceção do lançamento vence o padrão da categoria.
    expect(descriptions(await list(`${may}&budgetGroupId=${world.fixedGroup}`))).toEqual([
      "Mercado São João",
    ]);
    expect(descriptions(await list(`${may}&budgetGroupId=${world.funGroup}`))).toEqual(["Jantar"]);
    expect(await list(`${may}&budgetGroupId=none`)).toHaveLength(4);
    // Palavras em qualquer ordem, sem acento.
    expect(descriptions(await list(`${may}&q=joao%20MERC`))).toEqual(["Mercado São João"]);
    expect(await list(`${may}&q=joao%20padaria`)).toEqual([]);
  });

  it.each(["date_desc", "date_asc", "amount_desc", "amount_asc"])(
    "pagina por cursor sem repetir nem pular (%s)",
    async (sort) => {
      for (let index = 0; index < 5; index += 1) {
        await tx({
          description: `T${index}`,
          amountCents: -100 * (1 + (index % 2)),
          date: `2026-05-1${index % 2}`,
        });
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const suffix: string = cursor ? `&cursor=${cursor}` : "";
        const response = await request(`/transactions?${YEAR}&limit=2&sort=${sort}${suffix}`);
        const page = v1TransactionsResponse.parse(await response.json());
        seen.push(...page.data.map((row) => row.id));
        cursor = page.page.nextCursor;
      } while (cursor);
      const whole = await list(`${YEAR}&sort=${sort}`);
      expect(seen).toEqual(whole.map((row) => row.id));
      expect(new Set(seen).size).toBe(5);
    },
  );

  it.each([
    "tipo=saida",
    "type=debito",
    "date=2026-13-01",
    "date=2026-05-10&from=2026-05-01",
    "from=2026-05-02&to=2026-05-01",
    "from=2000-01-01&to=2026-01-01",
    "limit=500",
    "cursor=lixo",
  ])("recusa parâmetro inválido em vez de ignorar: %s", async (query) => {
    const response = await request(`/transactions?${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: expect.stringMatching(/^(validation_error|bad_request)$/) },
    });
  });

  it("não enxerga nem altera dados de outro usuário", async () => {
    const mine = await tx({ description: "Meu", amountCents: -100 });
    await createRule({ label: "regra minha", text: "alheio" });
    const owner = world;
    world = await seedWorld();
    await tx({ description: "Alheio", amountCents: -100 });

    const rows = await list(YEAR);
    expect(descriptions(rows)).toEqual(["Alheio"]);
    expect(rows[0]!.excluded).toBe(false);
    expect((await summary(YEAR)).totals.expensesCents).toBe(100);
    expect((await send("PATCH", `/transactions/${mine.id}`, { excluded: true })).status).toBe(404);
    for (const body of [{ categoryId: owner.leisure }, { budgetGroupId: owner.funGroup }]) {
      expect((await send("PATCH", `/transactions/${rows[0]!.id}`, body)).status).toBe(400);
    }
    expect(
      (await send("POST", "/exclusion-rules", { label: "x", accountId: owner.checking })).status,
    ).toBe(400);
  });
});

describe("exclusões", () => {
  it("regra de texto casa palavras inteiras em qualquer ordem e vale para lançamentos futuros", async () => {
    await createRule({ label: "família", text: "Fulana Exemplo Souza" });
    await tx({ description: "Transferência Recebida|FULANA SOUZA EXEMPLO", amountCents: 1000 });
    await tx({ description: "Pix recebido - Fulana Exemplo", amountCents: 2000 });
    await tx({ description: "Pix - Fulana Exemplo Souzamar", amountCents: 3000 });

    const rows = await list(`${YEAR}&sort=amount_asc`);
    expect(rows.map((row) => row.excluded)).toEqual([true, false, false]);
    expect(rows[0]!.exclusion).toMatchObject({ source: "rule", ruleId: expect.any(String) });
    expect(await list(`${YEAR}&exclusions=apply`)).toHaveLength(2);
    expect(await list(`${YEAR}&exclusions=only`)).toHaveLength(1);
  });

  it("a marcação do lançamento vence a regra nos dois sentidos e null volta à regra", async () => {
    const rule = await createRule({ label: "cartão da mãe", accountId: world.motherCard });
    const byRule = await tx({
      description: "Loja",
      amountCents: -100,
      accountId: world.motherCard,
    });
    const single = await tx({ description: "Adiantamento", amountCents: -200 });

    const patch = async (id: string, excluded: boolean | null) =>
      v1TransactionResponse.parse(
        await (await send("PATCH", `/transactions/${id}`, { excluded })).json(),
      ).data;

    expect(await patch(byRule.id, false)).toMatchObject({
      excluded: false,
      exclusion: { source: "transaction", ruleId: null },
    });
    expect(await patch(single.id, true)).toMatchObject({ excluded: true });
    expect((await summary(YEAR)).totals.expensesCents).toBe(100);
    expect(await patch(byRule.id, null)).toMatchObject({
      excluded: true,
      exclusion: { source: "rule", ruleId: rule.id },
    });
    expect((await summary(YEAR)).totals.expensesCents).toBe(0);

    expect((await request(`/exclusion-rules/${rule.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await summary(YEAR)).totals.expensesCents).toBe(100);
    expect((await request(`/exclusion-rules/${rule.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it.each([
    { label: "sem alvo" },
    { label: "dois alvos", text: "a", accountId: "b" },
    { label: "só pontuação", text: "---" },
    { label: "campo a mais", text: "a", userId: "x" },
  ])("recusa regra inválida: $label", async (body) => {
    expect((await send("POST", "/exclusion-rules", body)).status).toBe(400);
  });
});

describe("GET /api/v1/summary", () => {
  beforeEach(async () => {
    await createRule({ label: "cartão da mãe", accountId: world.motherCard });
    await createRule({ label: "caixinha", text: "Dinheiro Casa" });
    await createRule({ label: "família", text: "Fulana Exemplo" });

    await tx({ description: "Salário", amountCents: 500_000, date: "2026-01-05" });
    await tx({
      description: "Pix enviado - Imobiliária",
      amountCents: -120_000,
      date: "2026-01-10",
      categoryId: world.groceries,
    });
    await tx({ description: "LOJA 1/2", amountCents: -10_000, date: "2026-01-15" });
    await tx({ description: "LOJA 2/2", amountCents: -10_000, date: "2026-03-15" });
    await tx({ description: "Estorno", amountCents: 1_000, date: "2026-03-16" });
    await tx({
      description: "Bar",
      amountCents: -5_000,
      date: "2026-03-20",
      accountId: world.card,
      status: "pending",
    });
    // Fora: transferência e os três tipos de exclusão.
    await tx({ description: "Pagamento fatura", amountCents: -70_000, type: "transfer" });
    await tx({
      description: "Compra dela",
      amountCents: -33_000,
      date: "2026-02-01",
      accountId: world.motherCard,
    });
    await tx({ description: "Dinheiro reservado Casa", amountCents: -400_000 });
    await tx({ description: "Casa Dinheiro retirado", amountCents: 90_000 });
    await tx({ description: "Pix recebido - Fulana Exemplo", amountCents: 20_000 });
  });

  it("aplica as exclusões por padrão e fecha todas as quebras com o total", async () => {
    const data = await summary("from=2026-01-01&to=2026-04-30");
    expect(data.totals).toEqual({
      incomeCents: 501_000,
      expensesCents: 140_000,
      resultCents: 361_000,
      transactionCount: 5,
    });
    expect(data.monthlyAverage).toEqual({
      months: 4,
      incomeCents: 125_250,
      expensesCents: 35_000,
      resultCents: 90_250,
    });
    expect(data.byMonth.map((row) => [row.month, row.expensesCents])).toEqual([
      ["2026-01", 130_000],
      ["2026-02", 0],
      ["2026-03", 10_000],
      ["2026-04", 0],
    ]);
    for (const rows of [data.byMonth, data.byCategory, data.byBudgetGroup, data.byAccount]) {
      const sum = (key: keyof typeof data.totals) => rows.reduce((acc, row) => acc + row[key], 0);
      expect({
        incomeCents: sum("incomeCents"),
        expensesCents: sum("expensesCents"),
        resultCents: sum("resultCents"),
        transactionCount: sum("transactionCount"),
      }).toEqual(data.totals);
    }
    expect(data.byCategory[0]).toMatchObject({ name: "Mercado", expensesCents: 120_000 });
    expect(data.byBudgetGroup[0]).toMatchObject({ name: "Custos Fixos", expensesCents: 120_000 });
    expect(data.byBudgetGroup[1]).toMatchObject({ budgetGroupId: null, name: "Sem grupo" });
    expect(data.topExpenses.map((row) => row.amountCents)).toEqual([-120_000, -10_000, -10_000]);
    expect(data.byCounterparty).toContainEqual({
      name: "LOJA",
      incomeCents: 0,
      expensesCents: 20_000,
      resultCents: -20_000,
      transactionCount: 2,
    });
    expect(data.leftOut.pending).toMatchObject({ expensesCents: 5_000, transactionCount: 1 });
  });

  it("mostra o que as exclusões tiraram e soma tudo quando pedido", async () => {
    const applied = await summary(YEAR);
    expect(applied.leftOut.excluded).toMatchObject({
      incomeCents: 110_000,
      expensesCents: 433_000,
      transactionCount: 4,
    });
    const everything = await summary(`${YEAR}&exclusions=ignore`);
    expect(everything.totals).toMatchObject({ incomeCents: 611_000, expensesCents: 573_000 });
    const only = await summary(`${YEAR}&exclusions=only`);
    expect(only.totals).toEqual(applied.leftOut.excluded);
  });

  it("respeita status, filtros e top", async () => {
    expect((await summary(`${YEAR}&status=all`)).totals.expensesCents).toBe(145_000);
    expect((await summary(`${YEAR}&status=pending`)).totals.expensesCents).toBe(5_000);
    expect((await summary(`${YEAR}&q=loja`)).totals.expensesCents).toBe(20_000);
    expect((await summary(`${YEAR}&top=1`)).topExpenses).toHaveLength(1);
    expect((await summary(`${YEAR}&categoryId=${world.groceries}`)).totals).toMatchObject({
      incomeCents: 0,
      expensesCents: 120_000,
    });
  });

  it("sem exclusões, bate com os indicadores do front", async () => {
    const { cookie } = await createSessionCookie(world.userId);
    const front = await authedRequest(`/api/transactions/summary?${YEAR}`, cookie);
    const { totals } = await summary(`${YEAR}&exclusions=ignore`);
    expect(await front.json()).toMatchObject({
      incomeCents: totals.incomeCents,
      expensesCents: totals.expensesCents,
    });
  });
});

describe("PATCH /api/v1/transactions", () => {
  it("grava categoria e grupo como edição manual, sem tocar no resto", async () => {
    const before = await tx({ description: "Cinema", amountCents: -3000 });
    const response = await send("PATCH", `/transactions/${before.id}`, {
      categoryId: world.groceries,
      budgetGroupId: world.funGroup,
    });
    expect(response.status).toBe(200);
    const { data } = v1TransactionResponse.parse(await response.json());
    expect(data.category?.id).toBe(world.groceries);
    expect(data.budgetGroup).toEqual({
      id: world.funGroup,
      name: "Prazeres",
      source: "transaction",
    });
    expect(await readTransaction(before.id)).toEqual({
      ...before,
      categoryId: world.groceries,
      categorySource: "user",
      budgetGroupId: world.funGroup,
      updatedAt: expect.any(String),
    });

    const cleared = await send("PATCH", `/transactions/${before.id}`, { budgetGroupId: null });
    expect(v1TransactionResponse.parse(await cleared.json()).data.budgetGroup).toMatchObject({
      id: world.fixedGroup,
      source: "category",
    });
  });

  it.each([
    { amountCents: -1 },
    { date: "2026-01-01" },
    { accountId: "outra" },
    { categoryId: null, description: "x" },
    {},
  ])("recusa o corpo %j", async (body) => {
    const row = await tx({ description: "Cinema", amountCents: -3000 });
    expect((await send("PATCH", `/transactions/${row.id}`, body)).status).toBe(400);
    expect(await readTransaction(row.id)).toEqual(row);
  });

  it("grava um lote de 100 na ordem pedida", async () => {
    const rows = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        tx({ description: `Compra ${index}`, amountCents: -100 - index }),
      ),
    );
    const response = await send("PATCH", "/transactions", {
      updates: rows.map((row) => ({
        id: row.id,
        categoryId: world.leisure,
        budgetGroupId: world.funGroup,
        excluded: null,
      })),
    });
    expect(response.status).toBe(200);
    const { data } = v1UpdatedTransactionsResponse.parse(await response.json());
    expect(data.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(data.every((row) => row.category?.name === "Lazer")).toBe(true);
  });

  it("lote com um item inválido não grava nenhum e diz qual falhou", async () => {
    const row = await tx({ description: "Cinema", amountCents: -3000 });
    const other = await tx({ description: "Bar", amountCents: -1000 });
    const cases = [
      { bad: { id: "inexistente", excluded: true }, status: 404, id: "inexistente" },
      { bad: { id: row.id, categoryId: "nada" }, status: 400, id: "nada" },
      { bad: { id: row.id, budgetGroupId: "nada" }, status: 400, id: "nada" },
    ];
    for (const { bad, status, id } of cases) {
      const response = await send("PATCH", "/transactions", {
        updates: [{ id: other.id, categoryId: world.leisure }, bad],
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { details: { ids: [id] } } });
    }
    const repeated = { id: other.id, excluded: true };
    expect((await send("PATCH", "/transactions", { updates: [repeated, repeated] })).status).toBe(
      400,
    );
    expect(await readTransaction(other.id)).toEqual(other);
  });
});

describe("GET /api/v1/position e /catalog", () => {
  it("separa o que é do titular do cartão excluído e traz as faturas a vencer", async () => {
    await createRule({ label: "cartão da mãe", accountId: world.motherCard });
    const today = todayInSaoPaulo();
    const tomorrow = addDays(today, 1);
    for (const accountId of [world.card, world.motherCard]) {
      await createCreditCard({ accountId, limitCents: 500_000 });
    }
    const due = { dueDate: tomorrow, closingDate: addDays(today, -5), status: "closed" as const };
    await createBill({ ...due, accountId: world.card, totalCents: 40_000 });
    await createBill({ ...due, accountId: world.motherCard, totalCents: 90_000 });
    await createBill({
      ...due,
      accountId: world.card,
      totalCents: 7_000,
      dueDate: addDays(today, 60),
    });
    await createInvestment({
      userId: world.userId,
      connectionId: world.connectionId,
      name: "CDB",
      balanceCents: 200_000,
    });

    const text = await (await request("/position")).text();
    expect(text).not.toContain("4321");
    const { data } = v1PositionResponse.parse(JSON.parse(text));
    expect(data.asOf).toBe(today);
    expect(data.totals).toEqual({
      own: {
        cashCents: 150_000,
        investmentsCents: 200_000,
        cardDebtCents: 40_000,
        billsDueCents: 40_000,
      },
      excluded: {
        cashCents: 0,
        investmentsCents: 0,
        cardDebtCents: 90_000,
        billsDueCents: 90_000,
      },
    });
    const own = data.cards.find((card) => card.id === world.card)!;
    expect(own.excluded).toBe(false);
    expect(own.bills).toMatchObject([
      { dueDate: tomorrow, daysUntilDue: 1, totalCents: 40_000, estimated: false },
    ]);
    expect(data.cards.find((card) => card.id === world.motherCard)!.excluded).toBe(true);

    const wider = v1PositionResponse.parse(await (await request("/position?days=90")).json());
    expect(wider.data.totals.own.billsDueCents).toBe(47_000);
  });

  it("catálogo traz os ids que a escrita aceita", async () => {
    const { data } = v1CatalogResponse.parse(await (await request("/catalog")).json());
    expect(data.accounts.map((account) => account.id).sort()).toEqual(
      [world.checking, world.card, world.motherCard].sort(),
    );
    expect(data.categories).toContainEqual({
      id: world.groceries,
      name: "Mercado",
      kind: "expense",
      budgetGroupId: world.fixedGroup,
    });
    expect(data.budgetGroups.map((group) => group.name)).toEqual(
      expect.arrayContaining(["Custos Fixos", "Prazeres"]),
    );
  });
});

it("todayInSaoPaulo vira o dia à meia-noite local, não em UTC", () => {
  expect(todayInSaoPaulo(new Date("2026-12-21T02:59:00.000Z"))).toBe("2026-12-20");
  expect(todayInSaoPaulo(new Date("2026-12-21T03:00:00.000Z"))).toBe("2026-12-21");
});
