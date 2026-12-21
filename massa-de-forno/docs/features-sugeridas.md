# Features sugeridas para o Massa de Forno

Funcionalidades comuns em sistemas de restaurante que **ainda não existem** nesta versão.
Organizadas por área, com uma prioridade sugerida (⭐ = mais importante para começar).

## Operação do salão e cozinha
- ✅ **Status por item / fila da cozinha (KDS)** — feito.
- ✅ **Comanda por setor** (texto para impressora térmica) — feito. Falta: enviar direto para
  a impressora (ESC/POS), na fase da interface.
- **Reservas** — data, hora, nº de pessoas e contato; a mesa fica `reservada` no horário.
- ✅ **Juntar, separar e transferir mesas; mover pedidos** — feito.
- ✅ **Dividir a conta** (igual entre N pessoas ou por comanda) — feito.
- ✅ **Pagamento parcial da conta da mesa** — feito.
- ✅ **Pré-conta** em texto — feito.
- **Nº de pessoas na mesa** — para calcular ticket médio por pessoa.
- ✅ **Comanda individual** dentro da mesa — feito.
- **Dividir um item entre pessoas** (ex.: uma pizza dividida por 3 comandas).
- ✅ **Combos com escolhas** — feito.
- **Adicionais e variações** — "borda recheada", "porção extra de queijo", tamanhos (P/M/G).
- ✅ **Tempo de preparo** por etapa, com relatório de médias — feito.
- **Alerta de atraso** — destacar na fila itens acima de um tempo-limite por produto.

## Delivery (registrado, sem logística)
- ✅ **Cadastro de clientes** com histórico — feito.
- **Taxa de entrega por bairro/distância** — tabela de taxas em vez de digitar.
- **Campo "troco para"** no pagamento em dinheiro.
- **Status "saiu para entrega"** separado de "entregue" e campo para anotar quem levou.
- **Integração com iFood/apps** (importar pedidos) — fica para bem depois.

## Estoque e compras
- ✅ **Fornecedores** — feito (com prazo de pagamento/entrega e último preço pago).
- ✅ **Pedido de compra** com conferência no recebimento, entrada no estoque e conta a pagar — feito.
- ✅ **Validade e lote** dos insumos, com alerta de vencimento e consumo PVPS — feito.
- ✅ **Conversão de unidades** (comprar em caixa, usar em gramas) — feito.
- **Cotação** — pedir preço a vários fornecedores e escolher o melhor.
- **Devolução ao fornecedor** — hoje é uma saída de estoque manual.
- **Produção intermediária** — ex.: o molho bolonhesa é feito em panela e depois usado nos
  pratos (ficha técnica de "semi-acabados").
- ✅ **Lista de compras automática** — feito (gera pedidos de compra em rascunho).
- **Relatório de perdas** — saídas por vencimento/quebra.

## Financeiro
- ✅ **Caixa (abertura e fechamento)** com sangria, suprimento e conferência — feito.
- ✅ **Contas recorrentes** — feito (geração mensal sem duplicar).
- ✅ **Formas de pagamento configuráveis e taxas da maquininha** (bruto, taxa e líquido) — feito.
- **Vários caixas ao mesmo tempo** (ex.: salão e delivery) e troca de operador no turno.
- **Conciliação do cartão** — conferir o extrato da adquirente com o previsto.
- **Fluxo de caixa projetado** — saldo previsto para os próximos 30 dias.
- **DRE simplificado** — faturamento, CMV, despesas e lucro do mês.
- **Pagamento parcial** de contas a pagar/receber.
- **Centro de custo / categorias personalizáveis.**

## Relatórios
- ✅ Produtos mais e menos vendidos (curva ABC) — feito.
- ✅ CMV real do período (consumo × custo dos lotes) vs. faturamento — feito.
- ✅ Vendas por hora/dia da semana — feito.
- ✅ Ticket médio e 10% por garçom — feito.
- ✅ DRE simplificado, fluxo de caixa projetado, perdas e tempos de preparo — feito.
- **CMV teórico × real** — comparar o que a ficha técnica diz com o que saiu do estoque.
- **Exportar relatórios** (CSV/Excel/PDF) e gráficos, na fase da interface.

## Pessoas e segurança
- ✅ **Usuários e login** com perfis e permissões — feito.
- **Auditoria** — quem fez cada ação (cancelamentos, descontos, ajustes de estoque).
- ✅ **10% do garçom** — quanto cada garçom gerou de taxa de serviço (relatório) — feito.
- **Escala e ponto** de funcionários.

## Clientes e marketing
- ✅ Programa de **fidelidade** — protótipo de cartão carimbo feito. Falta: pontos por valor,
  vários prêmios e aviso ao cliente (WhatsApp) quando o prêmio for liberado.
- Cupons de desconto.
- Avaliação pós-atendimento.

## Fiscal e técnico
- **Emissão de NFC-e / NF-e** (obrigatório na operação real; normalmente via serviço terceiro).
- ✅ **Fuso horário** nos relatórios (`APP_TIMEZONE`) — feito.
- **Migrações de banco** versionadas (hoje o esquema é criado com `CREATE TABLE IF NOT EXISTS`).
- **Paginação** nas listagens.
- **Backup** automático do banco.
- Trocar SQLite por PostgreSQL quando houver vários computadores/caixas usando ao mesmo tempo.
- Documentação interativa da API (OpenAPI/Swagger).
