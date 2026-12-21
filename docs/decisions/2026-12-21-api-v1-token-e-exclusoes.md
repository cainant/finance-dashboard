# API v1 com token e regras de exclusão no servidor

- **Data:** 2026-12-21
- **PR:** #<n>

## Contexto

Um assistente pessoal lia as finanças abrindo o front no navegador: dependia da sessão, quebrava a cada mudança de
tela e refazia as contas no cliente, inclusive a parte de tirar dos totais o dinheiro que passa pela conta mas é de
terceiros. As rotas existentes só aceitam o cookie de sessão e seus DTOs mudam junto com o front.

## Decisão

Clientes externos usam `/api/v1`, com contrato próprio e token revogável; as exclusões são regra do servidor, e o
front continua com os números de antes. Uso em [../api-v1.md](../api-v1.md).

- **Contrato:** schemas separados em `packages/contracts/src/v1.ts`, estritos na entrada, e OpenAPI gerado deles
  (`openapi-v1.json`, conferido por teste). Em v1 só se acrescenta.
- **Token:** 32 bytes aleatórios com prefixo `lumen_`, SHA-256 no D1 e escopo `read` ou `read_write`. Vale só em
  `/api/v1`; criar e revogar token exige a sessão do navegador. `/api/v1` não lê cookie, por isso dispensa o CSRF.
- **Exclusão:** regra por conta **ou** por texto, em `exclusion_rules`, mais a exceção
  `transactions.excluded_override` (`NULL` segue as regras, `1` fora, `0` dentro). A exceção vence a regra e o sync
  nunca a escreve. É avaliada na leitura, então regra nova vale para o histórico sem reprocessar nada.
- **Padrões:** o resumo aplica as exclusões e informa em `leftOut` quanto saiu; a listagem mostra tudo e marca
  `excluded`. Uma lista que esconde linhas em silêncio atrapalha a conferência.
- **Privacidade:** documento, conta, telefone e e-mail no texto do banco saem mascarados.

## Alternativas descartadas

- **Aceitar o token nas rotas do front:** congelaria os DTOs da tela e daria ao token acesso a conexões e ajustes.
- **Token em secret do Worker:** trocar ou revogar exigiria deploy, e não haveria último uso nem escopo.
- **OAuth ou JWT:** para um cliente do próprio dono, só soma peças; JWT ainda perde a revogação imediata.
- **Gravar "excluído" em cada lançamento:** todo sync e toda regra nova exigiriam recalcular a tabela.
- **Nomes excluídos no código:** o repositório é público e a lista muda sem deploy.

## Consequências

- Migration `0009`: tabelas `api_tokens` e `exclusion_rules` e uma coluna anulável em `transactions`.
- `PATCH /api/transactions/:id` (front) e o `PATCH` da v1 usam o mesmo `domain/transaction-edits.ts`.
- Resumo da v1 e tela podem divergir quando há exclusões; `exclusions=ignore` devolve os números da tela.
- Apagar a conexão apaga a conta e, com ela, a regra por conta.
