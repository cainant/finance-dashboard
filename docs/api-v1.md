# API v1 — acesso de clientes externos

API HTTP para um programa seu (um assistente, uma planilha, um script) consultar e classificar os lançamentos do
Lumen sem abrir o navegador. Base: `https://<seu-domínio>/api/v1`. Os exemplos usam dados fictícios.

O contrato completo, campo a campo, está no OpenAPI 3.1: `GET /api/v1/openapi.json` (sem token) ou
[`packages/contracts/openapi-v1.json`](../packages/contracts/openapi-v1.json). Este documento cobre o que o schema não diz.

**Estabilidade:** em `/api/v1` só entram campos e parâmetros novos. Remover, renomear ou mudar o significado de
um campo exige `/api/v2`. O cliente deve ignorar campos que não conhece.

## Token

1. No Lumen, abra **Configurações → Acesso por API → Criar token**.
2. Dê um nome, escolha a permissão e a validade (90 dias, 1 ano ou sem validade).
3. Copie o token (`lumen_…`). Ele aparece uma única vez; o banco guarda só o SHA-256.
4. Guarde no cofre de segredos do cliente, por exemplo na variável `LUMEN_API_TOKEN`. Nunca em repositório, log,
   prompt ou URL.

| Permissão                  | Pode                                                                        |
| -------------------------- | --------------------------------------------------------------------------- |
| **Só leitura**             | Todos os `GET`                                                              |
| **Leitura e categorização** | Também `PATCH` de lançamentos e criar/apagar regras de exclusão            |

- **Rotação:** crie um token novo, troque no cliente, confira o "último uso" e revogue o antigo. Os dois valem ao
  mesmo tempo durante a troca (até 10 tokens por usuário).
- **Revogação:** vale na hora. Vazou? Revogue primeiro, crie depois.
- O token só abre `/api/v1`. Ele não entra no app, não lê conexões bancárias nem cria outros tokens.

## Convenções

- Header em toda chamada: `Authorization: Bearer <token>`.
- Dinheiro em centavos inteiros de BRL. Em lançamentos, negativo = saída. Em resumos, `expensesCents` é positivo.
- Datas `YYYY-MM-DD`; períodos incluem as duas pontas. Sem `from`/`to`: últimos 30 dias em America/Sao_Paulo.
- Parâmetro ou campo desconhecido é erro 400, para um filtro digitado errado não virar resposta sem filtro.
- CPF, CNPJ, número de conta, telefone e e-mail embutidos no texto do banco saem como `•••`.
- O User-Agent padrão do `urllib` do Python leva 403 da Cloudflare antes de chegar à API. Defina outro qualquer
  (`curl`, `requests` e `fetch` do Node passam).

```bash
export LUMEN="https://<seu-domínio>/api/v1"
api() { curl -sS -H "Authorization: Bearer $LUMEN_API_TOKEN" -H "content-type: application/json" "$@"; }
```

## Endpoints

| Método e rota                  | Para quê                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| `GET /catalog`                 | Ids e nomes de contas, categorias e grupos de metas                                  |
| `GET /transactions`            | Lançamentos com filtros e paginação                                                  |
| `PATCH /transactions/{id}`     | Trocar categoria, grupo ou exclusão de um lançamento                                 |
| `PATCH /transactions`          | O mesmo em lote de até 100, tudo ou nada                                             |
| `GET /summary`                 | Totais e agregações calculados no servidor                                           |
| `GET /position`                | Saldos, investimentos, cartões e faturas a vencer                                    |
| `GET /exclusion-rules`         | Regras de exclusão                                                                   |
| `POST /exclusion-rules`        | Criar regra por conta ou por texto                                                   |
| `DELETE /exclusion-rules/{id}` | Apagar regra                                                                         |

### Lançamentos

Filtros: `date` **ou** `from`/`to`, `type`, `status`, `accountId`, `categoryId`, `budgetGroupId` (`none` = sem
categoria/sem grupo), `q`, `exclusions`, `sort`, `limit` (até 200), `cursor`.

```bash
# Despesas de um dia
api "$LUMEN/transactions?date=2026-03-10&type=expense"

# Lançamentos de março sem grupo, maiores despesas primeiro
api "$LUMEN/transactions?from=2026-03-01&to=2026-03-31&budgetGroupId=none&sort=amount_asc"
```

```json
{
  "data": [
    {
      "id": "0b9f…",
      "date": "2026-03-10",
      "description": "Compra no débito - Padaria Exemplo",
      "counterparty": "Padaria Exemplo",
      "amountCents": -1250,
      "type": "expense",
      "status": "posted",
      "isTransfer": false,
      "account": { "id": "…", "name": "Conta", "institution": "Banco Aurora", "type": "checking" },
      "category": { "id": "…", "name": "Alimentação" },
      "budgetGroup": { "id": "…", "name": "Custos Fixos", "source": "category" },
      "installment": null,
      "excluded": false,
      "exclusion": null
    }
  ],
  "page": { "nextCursor": null }
}
```

**Paginação:** repita a mesma chamada com `cursor=<page.nextCursor>` até vir `null`. Mantenha filtros e `sort`; um
cursor de outra ordenação dá 400.

O `id` não muda entre sincronizações. Ele muda se a conexão com o banco for apagada e criada de novo, e quando o
banco troca um lançamento pendente por outro ao efetivá-lo.

### Escrita

Só existem três campos editáveis. Valor, data, conta e qualquer outro campo são recusados com 400.

| Campo           | Valor                                                                                   |
| --------------- | --------------------------------------------------------------------------------------- |
| `categoryId`    | id ou `null` (sem categoria). O sync não sobrescreve.                                   |
| `budgetGroupId` | id ou `null` (volta ao grupo da categoria)                                              |
| `excluded`      | `true` = fora dos resumos, `false` = dentro mesmo com regra, `null` = seguir as regras |

```bash
api -X PATCH "$LUMEN/transactions/$ID" -d '{"budgetGroupId":"<id do grupo>"}'

api -X PATCH "$LUMEN/transactions" -d '{"updates":[
  {"id":"<id 1>","categoryId":"<id da categoria>"},
  {"id":"<id 2>","excluded":true}
]}'
```

A resposta traz os lançamentos já atualizados. Se um item do lote for inválido, nada é gravado.

### Resumo

Mesmos filtros de período, conta, categoria, grupo e `q`, mais `status` (padrão `posted`), `exclusions` (padrão
`apply`) e `top` (padrão 10).

```bash
api "$LUMEN/summary?from=2026-01-01&to=2026-03-31"
```

Devolve `totals`, `monthlyAverage`, `byMonth`, `byCategory`, `byBudgetGroup`, `byAccount`, `topExpenses`,
`byCounterparty` e `leftOut`. Transferências entre contas próprias e pagamento de fatura nunca somam.

- `leftOut` mostra quanto as exclusões e os pendentes tiraram do total. Use para conferir antes de afirmar um número.
- `monthlyAverage` conta mês parcial como mês inteiro. Para uma média limpa, peça meses fechados.
- A tela do Lumen não aplica exclusões. Para bater com ela, use `exclusions=ignore`.

### Posição

```bash
api "$LUMEN/position?days=45"
```

`cards[].bills` lista as faturas não pagas, da mais próxima à mais distante. `estimated: true` é a fatura ainda
aberta, cujo valor pode subir. `totals.own` soma o que é do titular e `totals.excluded`, as contas e os cartões de
terceiros apontados por regra.

## Exclusões

Dinheiro que passa pela conta mas não é do titular (cartão de um parente, repasse, caixinha de terceiros) distorce o
resumo. Há três formas de tirá-lo, da mais ampla à mais específica:

```bash
# 1. Conta ou cartão inteiro
api -X POST "$LUMEN/exclusion-rules" -d '{"label":"Cartão de parente","accountId":"<id do catalog>"}'

# 2. Texto: todas as palavras, inteiras, em qualquer ordem, sem diferenciar acento ou maiúscula
api -X POST "$LUMEN/exclusion-rules" -d '{"label":"Família","text":"Fulano Exemplo"}'

# 3. Um lançamento avulso
api -X PATCH "$LUMEN/transactions/$ID" -d '{"excluded":true}'
```

A marcação no lançamento vence as regras, então `{"excluded":false}` traz de volta um item que uma regra pegou por
engano. Regras valem para o passado e para o que ainda vai chegar. Antes de criar uma regra de texto, confira o que
ela pega com `GET /transactions?q=<texto>`; a busca `q` aceita pedaço de palavra, a regra não.

A regra por conta é apagada junto com a conta. Se a conexão com o banco for removida e refeita, crie a regra de novo.
Investimentos não são afetados por regras.

## Erros

```json
{ "error": { "code": "validation_error", "message": "…", "details": { "issues": [] } } }
```

| HTTP | `code`                                | O que fazer                                                      |
| ---- | ------------------------------------- | ---------------------------------------------------------------- |
| 400  | `validation_error`, `bad_request`     | Corrigir parâmetro ou corpo; `details.issues[].path` aponta o campo            |
| 401  | `unauthorized`                        | Token ausente, errado, expirado ou revogado: não repetir         |
| 403  | `insufficient_scope`                  | Token só de leitura tentando escrever                            |
| 404  | `not_found`                           | Id inexistente ou de outro usuário                               |
| 409  | `conflict`                            | Limite de 50 regras atingido                                     |
| 413  | `bad_request`                   | Corpo acima de 32 KiB: dividir o lote                            |
| 500  | `internal_error`                      | Repetir uma vez; persistindo, informar o header `x-request-id`   |
