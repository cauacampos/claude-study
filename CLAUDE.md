# claude-study

Repositório de estudos com vários projetos independentes, um por pasta. Sempre trabalhe
dentro da pasta do projeto em questão e rode os comandos a partir dela.
Documentação e mensagens para o usuário em português.

## massa-de-forno/
API de gestão de restaurante — Node 22 + TypeScript (tsx), Express 5, Zod, `node:sqlite`.

- Comandos: `npm test`, `npm run typecheck`, `npm run seed`, `npm run dev`
- Dinheiro sempre em **centavos** (inteiros, sufixo `Cents`).
- Regras de negócio ficam em `src/modules/<modulo>/<modulo>.service.ts` (sem HTTP);
  `<modulo>.routes.ts` só traduz HTTP ↔ serviço. Serviços são ligados em `src/services.ts`.
- Operações com várias escritas usam `transaction()` de `src/db/connection.ts`.
- Toda mudança de estoque passa por movimentação (`ingredient_movements`).
- Mesa: pedidos ficam na conta da mesa (`table_bills`, módulo `bills`). Pedido entregue não
  libera a mesa; só pagar a conta (`BillsService.close`) libera. Balcão/delivery são pagos
  pedido a pedido (`OrdersService.close`).
- Pedidos: status é por item (`order_items.status`, com horários de cada etapa); o status do
  pedido é derivado (`recalcStatus`). Estoque baixa no envio à cozinha (`send`). Combo = item
  pai com preço + itens filhos (escolhas) com preço 0, que são os que a cozinha prepara.
- Login: toda rota (menos /health, /auth/login|setup e as rotas de cliente em /public: cardápio,
  pedido online delivery/retirada (`OnlineOrdersService`, acompanhado pelo código secreto
  `tracking_code`) e pedido pelo QR da mesa, que acham a mesa pelo código secreto `qr_token`) exige token; permissões por perfil com
  `allow(...)` de `src/http/auth.ts` nos `*.routes.ts`. Desconto só dono/gerente (`assertCanDiscount`).
- Estoque: entrada cria lote (validade opcional); saídas/consumo tiram do lote que vence antes
  (FEFO). Quantidades na unidade de estoque do insumo; outras unidades via `unitFactor`.
  Receber pedido de compra (`PurchasesService.receive`) dá entrada, atualiza custo e gera conta a pagar.
- Financeiro: formas de pagamento são uma tabela (`payment_methods`, com taxa e prazo); todo
  pagamento passa por `ReceivablesService.createFromSale`, que exige caixa aberto (`CashService`).
  Nos testes, `setup()` já abre um caixa.
- Relatórios (`ReportsService`) filtram pela data local (`localParts`, fuso `APP_TIMEZONE`);
  "venda" = conta de mesa paga ou pedido de balcão/delivery pago. Movimentações de estoque
  guardam `cost_cents` (base do CMV real).
- Fidelidade: `LoyaltyService.registerSale` é chamado ao pagar (pedido e conta da mesa);
  resgate em `OrdersService.redeemReward` (item a preço 0).
- Mudou tabela? Aumente `SCHEMA_VERSION` em `src/db/schema.ts` (bancos antigos pedem `npm run seed`).
- Ao mudar uma regra, atualize o teste em `test/` e a seção correspondente do README.
- Telas em `massa-de-forno/web/` (React 19 + Vite + TS, projeto separado com seu próprio
  `package.json`; comandos `npm run dev|build|typecheck` dentro de `web/`). Fala com a API por
  `/api` (proxy do Vite, sem CORS) via `src/api/client.ts`. Visual baseado nos layouts do
  usuário, com as cores da casa (marrom + laranja; nada de azul/roxo dos layouts de exemplo):
  tema claro e escuro por variáveis CSS em `src/styles/global.css`;
  sempre responsivo (celular, tablet, desktop). Sem fotos de pratos por enquanto. Permissões
  da tela espelham os grupos da API (`src/auth/AuthContext.tsx`).

## Agentes de revisão (`.claude/agents/`)
- `revisor`: bugs e regras deste arquivo, em toda mudança de código. Só lê.
- `estilo`: só o visual (CSS, estrutura das telas, alinhamento, tema claro/escuro, celular e
  computador), em toda mudança de tela ou CSS. Só lê.
- `seguranca`: ver a seção abaixo.
- O hook de parada (`.claude/hooks/revisar-ao-parar.sh`) pede os que se aplicam ao que mudou.

## Segurança, integridade e LGPD
- Agente `seguranca` (`.claude/agents/seguranca.md`): audita (só lê) ou implementa medidas
  aprovadas. Chame-o quando uma mudança mexer em login, perfis/permissões, rotas `/public`,
  dados pessoais (clientes, funcionários, fornecedores) ou financeiros; o hook de parada lembra.
- Cliente do catálogo e do QR da mesa **nunca** precisa de conta nem de cadastro; proteção
  para eles é do lado do servidor (código da mesa, limites, retorno sem dado interno).
- Dados pessoais: só o necessário para a finalidade; marketing/fidelidade com consentimento
  registrado; atender acesso/correção/eliminação anonimizando (vendas e contas ficam).
- Nada de segredo, banco ou dado pessoal real no repositório; nada de dado pessoal em logs.
