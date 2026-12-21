# Massa de Forno — Sistema de gestão do restaurante

API (back-end) para organizar o restaurante **Massa de Forno**: insumos, cardápio, mesas,
pedidos (mesa, balcão e delivery), contas a pagar, contas a receber e relatórios.

> Fase atual: **só código**, sem interface visual. A interface e o fluxo de telas serão
> planejados depois.

## Stack

| Peça | Para quê |
|---|---|
| Node.js 22 + TypeScript (rodando com `tsx`) | linguagem e execução |
| Express 5 | servidor HTTP / rotas |
| Zod | validação dos dados que chegam na API |
| SQLite nativo do Node (`node:sqlite`) | banco de dados em um arquivo, sem instalar nada |
| `node:test` | testes automatizados |

## Como rodar

```bash
cd massa-de-forno
```

```bash
npm install
```

```bash
npm run seed
```

```bash
npm run dev
```

A API sobe em `http://localhost:3000`. O banco fica em `data/massa-de-forno.db`
(variáveis `PORT` e `DB_PATH` mudam isso). `npm run seed` **apaga** o banco e recria com
dados de exemplo (insumos, 5 pratos/bebidas com ficha técnica, 8 mesas e 3 contas a pagar).

Outros comandos: `npm test` (testes), `npm run typecheck` (checagem de tipos).

## Organização do código

```
src/
  server.ts            # sobe o servidor
  app.ts               # monta o Express: rotas + tratamento de erros
  services.ts          # cria os serviços e liga um ao outro
  db/                  # conexão, esquema (tabelas) e seed
  shared/              # erros, datas, validações reutilizáveis
  modules/
    ingredients/       # insumos e movimentações de estoque
    products/          # cardápio e ficha técnica
    tables/            # mesas
    orders/            # pedidos (o "coração" do sistema)
    payables/          # contas a pagar
    receivables/       # contas a receber
    reports/           # resumo do período
test/                  # testes (banco em memória)
docs/                  # documentação extra
```

Cada módulo tem dois arquivos:

- `*.service.ts` — **regras de negócio** + validação (Zod). Não sabe nada de HTTP.
- `*.routes.ts` — **rotas HTTP** finas: leem a requisição, chamam o serviço, devolvem JSON.

Assim as regras podem ser testadas direto, sem subir servidor (veja `test/`).

## Regras de negócio principais

**Dinheiro é sempre em centavos** (`priceCents: 4890` = R$ 48,90).

### Insumos
- Toda alteração de estoque vira uma **movimentação** (`entrada`, `saida`, `ajuste`, `consumo`),
  então o histórico sempre explica o saldo.
- `ajuste` = inventário: você informa a quantidade **contada** e o sistema calcula a diferença.
- `saida` manual não pode deixar o estoque negativo. Já o `consumo` dos pedidos pode
  (o prato já foi vendido) — saldo negativo indica que o estoque físico precisa de ajuste.
- `lowStock: true` quando o estoque está no mínimo ou abaixo.

### Cardápio
- Cada produto tem uma **ficha técnica** (quanto de cada insumo ele usa).
- O sistema calcula o **custo (CMV)** e a **margem** do prato com base no custo dos insumos.

### Mesas
- Status: `livre`, `ocupada`, `reservada`, `inativa`.
- `ocupada` é automático: abrir pedido ocupa, fechar/cancelar libera.
- Uma mesa só pode ter **um pedido aberto** por vez.

### Pedidos
- Tipos: `mesa` (taxa de serviço padrão 10%), `balcao` e `delivery`.
- **Delivery só é registrado** (endereço, telefone, taxa de entrega). Chamar entregador é
  feito **fora** do sistema.
- Fluxo: `aberto → em_preparo → pronto → entregue`, depois `fechado` (pago) ou `cancelado`.
- O estoque é baixado quando o pedido vai para a cozinha (`em_preparo`). Item adicionado
  depois disso já é baixado na hora e o pedido volta para `em_preparo`.
- Item que já foi para a cozinha não pode ser removido (use desconto).
- O preço do item é "congelado" no momento do pedido.
- **Fechar** exige que a soma dos pagamentos seja exatamente o total. Aceita vários
  pagamentos (dividir entre Pix e cartão, por exemplo).
- Cancelar exige motivo e não devolve ao estoque o que já foi preparado.

### Contas a receber
- Geradas automaticamente ao fechar um pedido, uma por forma de pagamento:
  - `dinheiro` / `pix` → já nasce **recebida**
  - `cartao_debito` → pendente, previsão D+1
  - `cartao_credito` → pendente, previsão D+30
  - `fiado` → pendente, D+30 (exige nome do cliente)
- Também podem ser lançadas manualmente (ex.: encomenda para festa).

### Contas a pagar
- Categorias: fornecedor, aluguel, energia, água, gás, salário, imposto, manutenção, outros.
- "Vencida" é calculado: pendente com vencimento antes de hoje (`?status=vencida`).

## Endpoints

| Método | Rota | O que faz |
|---|---|---|
| GET | `/health` | verifica se a API está no ar |
| GET/POST | `/ingredients` | listar (`?lowStock=true`) / criar insumo |
| GET/PATCH | `/ingredients/:id` | ver / editar |
| GET/POST | `/ingredients/:id/movements` | histórico / registrar entrada, saída, ajuste |
| GET/POST | `/products` | listar (`?category=massas`) / criar produto |
| GET/PATCH | `/products/:id` | ver / editar |
| PUT | `/products/:id/recipe` | substituir ficha técnica |
| GET/POST | `/tables` | listar (`?status=livre`) / criar mesa |
| GET/PATCH | `/tables/:id` | ver / editar |
| POST | `/tables/:id/status` | marcar `livre`, `reservada` ou `inativa` |
| GET/POST | `/orders` | listar (`?status=ativos&type=delivery&date=2026-12-21`) / abrir pedido |
| GET/PATCH | `/orders/:id` | ver / editar dados (cliente, desconto, taxa...) |
| POST | `/orders/:id/items` | adicionar item |
| DELETE | `/orders/:id/items/:itemId` | remover item (só antes da cozinha) |
| POST | `/orders/:id/advance` | avançar status |
| POST | `/orders/:id/close` | fechar com pagamentos |
| POST | `/orders/:id/cancel` | cancelar com motivo |
| GET/POST | `/payables` | listar (`?status=vencida&category=...&from=&to=`) / criar |
| GET/PATCH | `/payables/:id` | ver / editar (só pendentes) |
| POST | `/payables/:id/pay` · `/cancel` | pagar / cancelar |
| GET/POST | `/receivables` | listar / lançar manualmente |
| POST | `/receivables/:id/receive` · `/cancel` | dar baixa / cancelar |
| GET | `/reports/summary?from=&to=` | vendas, financeiro e estoque baixo do período |

Erros voltam como `{ "error": "mensagem" }` com status 400 (dados inválidos, com `issues`),
404 (não encontrado), 409 (conflito de estado, ex.: pagar conta já paga) ou 500.

### Exemplo: um atendimento na mesa 1

```bash
curl -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"type":"mesa","tableId":1,"items":[{"productId":1,"quantity":2},{"productId":4}]}'
```

```bash
curl -X POST localhost:3000/orders/1/advance
```

```bash
curl -X POST localhost:3000/orders/1/close -H 'content-type: application/json' \
  -d '{"payments":[{"method":"pix","amountCents":11528}]}'
```

```bash
curl localhost:3000/reports/summary
```

### Exemplo: pedido delivery

```bash
curl -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"type":"delivery","customerName":"Ana","customerPhone":"11999990000","deliveryAddress":"Rua das Flores, 10","deliveryFeeCents":800,"items":[{"productId":2}]}'
```

## Próximos passos

Veja [`docs/features-sugeridas.md`](docs/features-sugeridas.md) para ideias de funcionalidades
que costumam existir em sistemas de restaurante e ainda não estão aqui.
