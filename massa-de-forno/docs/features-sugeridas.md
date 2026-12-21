# Features sugeridas para o Massa de Forno

Funcionalidades comuns em sistemas de restaurante que **ainda não existem** nesta versão.
Organizadas por área, com uma prioridade sugerida (⭐ = mais importante para começar).

## Operação do salão e cozinha
- ⭐ **Status por item / tela da cozinha (KDS)** — hoje o status é do pedido inteiro. Com status
  por item, a cozinha vê exatamente o que preparar e o garçom sabe o que já saiu.
- ⭐ **Impressão de comanda na cozinha** (por setor: cozinha, bar, sobremesas).
- **Reservas** — data, hora, nº de pessoas e contato; a mesa fica `reservada` no horário.
- **Juntar e transferir mesas** — mover a conta da mesa 3 para a 5, ou unir as contas das duas.
- **Dividir a conta** — por pessoa ou por itens (hoje dá para dividir só pelas formas de pagamento).
- **Pagamento parcial da conta da mesa** — um cliente paga sua parte e vai embora antes dos outros.
- **Pedir a conta / pré-conta** — imprimir o extrato da conta da mesa antes do pagamento.
- **Nº de pessoas na mesa** — para calcular ticket médio por pessoa.
- **Comanda individual** — cada cliente com sua comanda dentro da mesma mesa.
- **Adicionais e variações** — "borda recheada", "porção extra de queijo", tamanhos (P/M/G).
- **Tempo de preparo** — medir quanto tempo cada pedido ficou em cada status.

## Delivery (registrado, sem logística)
- **Cadastro de clientes** — reaproveitar endereço e telefone; histórico de pedidos.
- **Taxa de entrega por bairro/distância** — tabela de taxas em vez de digitar.
- **Campo "troco para"** no pagamento em dinheiro.
- **Status "saiu para entrega"** separado de "entregue" e campo para anotar quem levou.
- **Integração com iFood/apps** (importar pedidos) — fica para bem depois.

## Estoque e compras
- ⭐ **Fornecedores** — cadastro com contato e o que fornecem.
- ⭐ **Pedido de compra** — registrar a compra, dar entrada no estoque e **gerar a conta a pagar**
  automaticamente (liga estoque ↔ financeiro).
- **Validade e lote** dos insumos, com alerta de vencimento.
- **Conversão de unidades** (comprar em caixa, usar em gramas).
- **Produção intermediária** — ex.: o molho bolonhesa é feito em panela e depois usado nos
  pratos (ficha técnica de "semi-acabados").
- **Lista de compras automática** — o que está abaixo do mínimo e quanto pedir.
- **Relatório de perdas** — saídas por vencimento/quebra.

## Financeiro
- ⭐ **Caixa (abertura e fechamento)** — valor inicial, sangrias, suprimentos e conferência no fim
  do dia (quanto deveria ter vs. quanto tem).
- ⭐ **Contas recorrentes** — aluguel, energia etc. gerados todo mês automaticamente.
- **Taxas da maquininha** — descontar o % do cartão no valor a receber.
- **Fluxo de caixa projetado** — saldo previsto para os próximos 30 dias.
- **DRE simplificado** — faturamento, CMV, despesas e lucro do mês.
- **Pagamento parcial** de contas a pagar/receber.
- **Centro de custo / categorias personalizáveis.**

## Relatórios
- Produtos mais vendidos e menos vendidos (curva ABC).
- CMV real do período (consumo × custo) vs. faturamento.
- Vendas por hora/dia da semana (para escalar equipe).
- Ticket médio por garçom.

## Pessoas e segurança
- ⭐ **Usuários e login** com perfis (dono, gerente, caixa, garçom, cozinha) e permissões
  (ex.: só gerente dá desconto ou cancela pedido).
- **Auditoria** — quem fez cada ação (cancelamentos, descontos, ajustes de estoque).
- **Comissão/10% do garçom** — quanto cada garçom gerou de taxa de serviço.
- **Escala e ponto** de funcionários.

## Clientes e marketing
- Programa de **fidelidade** (pontos, "a 10ª lasanha é grátis").
- Cupons de desconto.
- Avaliação pós-atendimento.

## Fiscal e técnico
- **Emissão de NFC-e / NF-e** (obrigatório na operação real; normalmente via serviço terceiro).
- **Fuso horário** — hoje os relatórios usam a data em UTC; para o Brasil (UTC-3) um pedido
  fechado às 22h pode cair no dia seguinte. Guardar e filtrar pelo fuso local.
- **Migrações de banco** versionadas (hoje o esquema é criado com `CREATE TABLE IF NOT EXISTS`).
- **Paginação** nas listagens.
- **Backup** automático do banco.
- Trocar SQLite por PostgreSQL quando houver vários computadores/caixas usando ao mesmo tempo.
- Documentação interativa da API (OpenAPI/Swagger).
