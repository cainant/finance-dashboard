/** Texto da API v1: normalização, contraparte e mascaramento (dados fictícios). */
import { sql, type SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import {
  counterpartyGroupSql,
  counterpartySql,
  maskSensitive,
  normalizeWords,
  normalizedSql,
} from "../src/v1/text";
import { db } from "./helpers";

async function evaluate(expression: SQL): Promise<string | null> {
  const [row] = await db.all<{ value: string | null }>(sql`SELECT ${expression} AS value`);
  return row!.value;
}

describe("normalização", () => {
  it.each([
    ["Pix recebido - JOSÉ Conceição", ["pix", "recebido", "jose", "conceicao"]],
    ["Transferência|Ana.Ana", ["transferencia", "ana"]],
    [" --- ", []],
  ])("%s", (text, words) => {
    expect(normalizeWords(text)).toEqual(words);
  });

  it("o SQL casa com o JS, inclusive acento maiúsculo", async () => {
    const text = "PÉROLA ÀÇÃO|José-Conceição ÜBER*Trip";
    const normalized = await evaluate(normalizedSql(sql`${text}`));
    expect(normalized!.split(/\s+/)).toEqual(normalizeWords(text));
  });
});

describe("contraparte", () => {
  it.each([
    ["Transferência Recebida|MARIA EXEMPLO", null, "MARIA EXEMPLO"],
    ["Pix enviado  - Maria Exemplo", null, "Maria Exemplo"],
    ["Pix enviado para Maria Exemplo", null, "Maria Exemplo"],
    ["Pix recebido Maria Exemplo", "OUTRO", "Maria Exemplo"],
    ["Salário recebido - Portabilidade -", null, "Portabilidade"],
    ["PADARIA CENTRAL", "Padaria Central", "Padaria Central"],
    ["PADARIA CENTRAL", null, null],
    ["Pix enviado - ", "Loja", "Loja"],
  ])("%s (%s) → %s", async (description, merchant, expected) => {
    expect(await evaluate(counterpartySql(sql`${description}`, sql`${merchant}`))).toBe(expected);
  });

  it.each([
    ["LOJA DE TINTAS 3/10", "LOJA DE TINTAS"],
    ["LOJA24 10/12", "LOJA24"],
    ["LOJA 24", "LOJA 24"],
  ])("agrupa parcelas: %s → %s", async (description, expected) => {
    expect(await evaluate(counterpartyGroupSql(sql`${description}`, sql`NULL`))).toBe(expected);
  });
});

describe("mascaramento", () => {
  it.each([
    ["Pix 123.456.789-00 Maria", "Pix ••• Maria"],
    ["Pix ***.456.789-** Maria", "Pix ••• Maria"],
    ["Pix 12.345.678/0001-90 Loja", "Pix ••• Loja"],
    ["QR Pix 12.345.678 MARIA MEI", "QR Pix ••• MARIA MEI"],
    ["TED BCO 999 AGE 12  CTA 1234567  - SAQUE", "TED BCO 999 AGE •••  CTA •••  - SAQUE"],
    ["Pix para 12345678900", "Pix para •••"],
    ["Conta 1234-5", "Conta •••"],
    ["Pix maria@exemplo.com.br", "Pix •••"],
    ["UBER TRIP 99", "UBER TRIP 99"],
    ["LOJA 10/12", "LOJA 10/12"],
  ])("%s → %s", (text, expected) => {
    expect(maskSensitive(text)).toBe(expected);
  });
});
