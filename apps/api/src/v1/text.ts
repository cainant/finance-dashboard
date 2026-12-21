/**
 * Texto dos lançamentos na API v1: normalização para casar palavras,
 * contraparte e mascaramento de documentos.
 *
 * Normalização e contraparte existem em SQL porque filtro, regra de exclusão e
 * agrupamento rodam no D1 (10 ms de CPU no Workers Free). `normalizeWords` é o
 * espelho em JS, usado nos termos que entram na consulta.
 */
import { sql, type SQL } from "drizzle-orm";

const ACCENTS: ReadonlyArray<readonly [string, string]> = [
  ["áàâãäÁÀÂÃÄ", "a"],
  ["éèêëÉÈÊË", "e"],
  ["íìîïÍÌÎÏ", "i"],
  ["óòôõöÓÒÔÕÖ", "o"],
  ["úùûüÚÙÛÜ", "u"],
  ["çÇ", "c"],
];
const SEPARATORS = "|-*./,:_";

const REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ...ACCENTS.flatMap(([from, to]) => [...from].map((char) => [char, to] as const)),
  ...[...SEPARATORS].map((char) => [char, " "] as const),
];

/** Palavras normalizadas: sem acento, minúsculas, sem pontuação de separação. */
export function normalizeWords(text: string): string[] {
  let value = text;
  for (const [from, to] of REPLACEMENTS) value = value.replaceAll(from, to);
  return [...new Set(value.toLowerCase().split(/\s+/).filter(Boolean))];
}

/**
 * Mesma normalização em SQL. O `lower` do SQLite só cobre ASCII, por isso os
 * acentos maiúsculos também entram na troca. Os caracteres são constantes deste
 * arquivo (sem aspas), então `sql.raw` não recebe entrada do cliente e não gasta
 * os 100 parâmetros por consulta do D1.
 */
export function normalizedSql(expression: SQL): SQL {
  const open = "replace(".repeat(REPLACEMENTS.length);
  const close = REPLACEMENTS.map(([from, to]) => `, '${from}', '${to}')`).join("");
  return sql`lower(${sql.raw(open)}${expression}${sql.raw(close)})`;
}

/** Prefixos do extrato que vêm antes do nome quando não há separador. */
const COUNTERPARTY_PREFIXES = [
  "Transferência Pix enviada ",
  "Transferência Pix recebida ",
  "Pix enviado devolvido ",
  "Pix enviado para ",
  "Pix recebido de ",
  "Pix enviado ",
  "Pix recebido ",
  "Pagamento com QR Pix ",
  "Pagamento com Pix ",
] as const;

/** Descrição sem o sufixo de parcela (`LOJA 3/10` → `LOJA`): parcelas agrupam juntas. */
function withoutInstallment(description: SQL): SQL {
  return sql`CASE WHEN ${description} GLOB '* [0-9]/[0-9]*' OR ${description} GLOB '* [0-9][0-9]/[0-9]*'
    THEN trim(rtrim(${description}, '0123456789/')) ELSE trim(${description}) END`;
}

/**
 * Contraparte: o que vem depois de `|` (Open Finance) ou ` - ` (conector do
 * banco), depois de um prefixo de Pix conhecido, ou o estabelecimento. `NULL`
 * quando nada disso existe.
 */
export function counterpartySql(description: SQL, merchant: SQL): SQL {
  const prefixes = COUNTERPARTY_PREFIXES.map((prefix) => {
    const [length, text] = [sql.raw(String(prefix.length)), sql.raw(`'${prefix}'`)];
    return sql`WHEN substr(${description}, 1, ${length}) = ${text} THEN substr(${description}, ${length} + 1)`;
  });
  return sql`COALESCE(NULLIF(trim(CASE
    WHEN instr(${description}, '|') > 0 THEN substr(${description}, instr(${description}, '|') + 1)
    WHEN instr(${description}, ' - ') > 0
      THEN substr(${description}, instr(${description}, ' - ') + 3)
    ${sql.join(prefixes, sql.raw(" "))}
  END, ' -'), ''), NULLIF(trim(${merchant}), ''))`;
}

/** Nome de agrupamento: contraparte ou, sem ela, a descrição sem a parcela. */
export function counterpartyGroupSql(description: SQL, merchant: SQL): SQL {
  return sql`COALESCE(${counterpartySql(description, merchant)}, ${withoutInstallment(description)})`;
}

const MASK = "•••";
const SENSITIVE_PATTERNS: readonly RegExp[] = [
  // CPF formatado (inclusive o já parcialmente mascarado do extrato); depois CNPJ e
  // a raiz de CNPJ que o extrato põe antes do nome de um MEI.
  /[\d*•xX]{3}\.\d{3}\.\d{3}-[\d*•xX]{2}/g,
  /\d{2}\.\d{3}\.\d{3}(?:\/\d{4}-\d{2})?/g,
  // Agência e conta rotuladas ("AGE 1", "CTA 12345-6").
  /(?<=\b(?:AGE|AG|AGENCIA|AGÊNCIA|CTA|CC|CONTA)[ .:]{1,3})\d[\d.-]*/gi,
  // Conta com dígito verificador e sequências longas (CPF/CNPJ/telefone/conta crus).
  /\b\d{4,}-\d\b/g,
  /\d{7,}(?:-\d+)?/g,
  // Chave Pix por e-mail.
  /\S+@\S+\.\S+/g,
];

/** Mascara documentos, contas e chaves de terceiros embutidos no texto do banco. */
export function maskSensitive(text: string): string {
  return SENSITIVE_PATTERNS.reduce((value, pattern) => value.replace(pattern, MASK), text);
}
