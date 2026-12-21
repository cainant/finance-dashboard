import { expect, test } from "@playwright/test";

/** Ciclo completo: criar pela tela, usar sem cookie e revogar. */
test("Configurações: token criado lê a API v1 e para de valer ao ser revogado", async ({
  page,
  playwright,
  baseURL,
}) => {
  const name = `e2e ${Date.now()}`;
  await page.goto("/settings");
  await page.getByRole("button", { name: "Criar token" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome").fill(name);
  await dialog.getByRole("button", { name: "Criar token" }).click();
  const token = await dialog.getByLabel("Token criado").inputValue();
  expect(token).toMatch(/^lumen_[\w-]{43}$/);
  await dialog.getByRole("button", { name: "Já guardei" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.content()).not.toContain(token);

  // Contexto novo: sem o cookie da sessão, só o token.
  const client = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  });
  const summary = "/api/v1/summary?from=2026-01-01&to=2026-12-31";
  expect((await client.get(summary)).status()).toBe(200);
  // "Só leitura" é o padrão da tela.
  const write = await client.patch("/api/v1/transactions/qualquer", {
    data: { categoryId: null },
  });
  expect(write.status()).toBe(403);

  await page.getByRole("button", { name: `Revogar ${name}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revogar token" }).click();
  await expect(page.getByRole("button", { name: `Revogar ${name}` })).toHaveCount(0);
  expect((await client.get(summary)).status()).toBe(401);
  await client.dispose();
});
