/**
 * Esquema do banco de dados (SQLite).
 *
 * Convenções:
 * - Valores em dinheiro são guardados em CENTAVOS (inteiros) para evitar
 *   erros de arredondamento com ponto flutuante. Ex.: R$ 12,50 => 1250.
 * - Datas com hora usam ISO 8601 (ex.: 2026-12-21T19:30:00.000Z).
 * - Datas sem hora (vencimentos) usam o formato YYYY-MM-DD.
 */
/**
 * Versão da estrutura do banco. Aumente sempre que mudar uma tabela: bancos
 * criados com versão antiga são recusados com uma mensagem pedindo o seed.
 * (Quando o sistema tiver dados reais, isso vira um sistema de migrações.)
 */
export const SCHEMA_VERSION = 14;

export const SCHEMA_SQL = /* sql */ `
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- USUÁRIOS E LOGIN
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,
  username       TEXT    NOT NULL UNIQUE,
  password_hash  TEXT    NOT NULL, -- scrypt$sal$hash (a senha nunca é guardada)
  role           TEXT    NOT NULL CHECK (role IN ('dono','gerente','caixa','garcom','cozinha')),
  active         INTEGER NOT NULL DEFAULT 1,
  last_login_at  TEXT,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);

-- Sessões de login. Guardamos só o hash do token: quem ler o banco não consegue se passar pelo usuário.
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash  TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  created_at  TEXT    NOT NULL,
  expires_at  TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------
-- CLIENTES
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,
  phone          TEXT    UNIQUE,   -- só dígitos (ex.: 11999990000)
  email          TEXT,
  address        TEXT,             -- endereço de entrega padrão
  address_notes  TEXT,             -- complemento / ponto de referência
  birth_date     TEXT,             -- YYYY-MM-DD
  notes          TEXT,             -- observação do atendimento; o salão vê e edita (sem dado de saúde: alergia vai na obs. do pedido)
  active         INTEGER NOT NULL DEFAULT 1,
  -- Consentimentos (LGPD): data em que o cliente aceitou; NULL = não aceitou (ou revogou).
  loyalty_consent_at    TEXT,
  marketing_consent_at  TEXT,
  -- Anonimizado (pedido do titular ou retenção): contato apagado, vendas mantidas.
  anonymized_at  TEXT,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------
-- TRILHA DE AUDITORIA E CONFIGURAÇÕES
-- ---------------------------------------------------------------------------
-- Quem fez o quê e quando (cancelamentos, descontos, caixa, preços, usuários, LGPD).
-- Sem dado pessoal de cliente em details (nada de nome, telefone ou IP). Guardada 5 anos.
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT    NOT NULL,
  user_id    INTEGER REFERENCES users(id), -- NULL = o próprio sistema (ex.: retenção automática)
  -- "Foto" de quem fez, no momento da ação (não muda se o usuário for renomeado depois).
  user_username TEXT,
  user_name     TEXT,
  action     TEXT    NOT NULL,
  entity     TEXT    NOT NULL,
  entity_id  INTEGER,
  details    TEXT    -- JSON curto
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);

-- Configurações simples (chave/valor). Ex.: privacy_contact (contato do aviso de privacidade).
-- Pedido online pelo cardápio (sem login): liga/desliga, entrega e retirada, taxa fixa e mínimo.
CREATE TABLE IF NOT EXISTS online_order_settings (
  id                 INTEGER PRIMARY KEY CHECK (id = 1),
  active             INTEGER NOT NULL DEFAULT 1,
  delivery_enabled   INTEGER NOT NULL DEFAULT 1,
  pickup_enabled     INTEGER NOT NULL DEFAULT 1,
  delivery_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  min_order_cents    INTEGER NOT NULL DEFAULT 0 CHECK (min_order_cents >= 0),
  updated_at         TEXT    NOT NULL
);
INSERT OR IGNORE INTO online_order_settings (id, updated_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Cupons de desconto do pedido online. Usos = pedidos não cancelados com o cupom.
CREATE TABLE IF NOT EXISTS coupons (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  code            TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  kind            TEXT    NOT NULL CHECK (kind IN ('percent','fixed')),
  value           INTEGER NOT NULL CHECK (value > 0), -- % (1 a 100) ou centavos
  min_order_cents INTEGER NOT NULL DEFAULT 0 CHECK (min_order_cents >= 0),
  valid_until     TEXT,    -- YYYY-MM-DD (inclusive); null = sem validade
  max_uses        INTEGER CHECK (max_uses > 0),
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  updated_at  TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- FORNECEDORES
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS suppliers (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT    NOT NULL UNIQUE,
  document           TEXT,              -- CNPJ/CPF, só dígitos
  contact_name       TEXT,
  phone              TEXT,
  email              TEXT,
  payment_term_days  INTEGER NOT NULL DEFAULT 0, -- prazo de pagamento (vencimento = recebimento + prazo)
  lead_time_days     INTEGER NOT NULL DEFAULT 1, -- dias entre pedir e receber
  notes              TEXT,
  active             INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT    NOT NULL,
  updated_at         TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------
-- INSUMOS (estoque)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ingredients (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  name                  TEXT    NOT NULL UNIQUE,
  unit                  TEXT    NOT NULL CHECK (unit IN ('kg','g','l','ml','un')), -- unidade de estoque
  stock_quantity        REAL    NOT NULL DEFAULT 0,
  min_stock             REAL    NOT NULL DEFAULT 0, -- ponto de pedido
  max_stock             REAL,                       -- estoque ideal (até onde a lista de compras repõe)
  cost_per_unit_cents   INTEGER NOT NULL DEFAULT 0, -- custo por unidade de estoque
  preferred_supplier_id INTEGER REFERENCES suppliers(id),
  purchase_unit         TEXT,                       -- unidade em que costuma ser comprado (ex.: caixa)
  active                INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT    NOT NULL,
  updated_at            TEXT    NOT NULL
);

-- Unidades de compra de cada insumo e quanto valem na unidade de estoque.
-- Ex.: Queijo (estoque em kg) -> "caixa" = 5 (kg); Refrigerante (un) -> "fardo" = 12.
-- kg<->g e l<->ml já são convertidos automaticamente, sem cadastro.
CREATE TABLE IF NOT EXISTS ingredient_units (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id  INTEGER NOT NULL REFERENCES ingredients(id),
  name           TEXT    NOT NULL,
  factor         REAL    NOT NULL CHECK (factor > 0),
  UNIQUE (ingredient_id, name)
);

-- Lotes: cada entrada vira um lote, com validade opcional. As saídas e o
-- consumo tiram primeiro do lote que vence antes (PVPS / FEFO).
CREATE TABLE IF NOT EXISTS ingredient_batches (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id     INTEGER NOT NULL REFERENCES ingredients(id),
  code              TEXT,              -- lote do fabricante
  quantity          REAL    NOT NULL,  -- quantidade que entrou (unidade de estoque)
  remaining         REAL    NOT NULL,  -- quanto ainda resta do lote
  expires_at        TEXT,              -- YYYY-MM-DD
  unit_cost_cents   INTEGER NOT NULL DEFAULT 0,
  purchase_order_id INTEGER REFERENCES purchase_orders(id),
  received_at       TEXT    NOT NULL,
  discarded_at      TEXT
);

-- Histórico de toda alteração de estoque (auditoria).
CREATE TABLE IF NOT EXISTS ingredient_movements (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id  INTEGER NOT NULL REFERENCES ingredients(id),
  type           TEXT    NOT NULL CHECK (type IN ('entrada','saida','ajuste','consumo')),
  quantity       REAL    NOT NULL, -- variação aplicada ao estoque (positiva ou negativa)
  reason         TEXT,
  order_id       INTEGER REFERENCES orders(id),
  purchase_order_id INTEGER REFERENCES purchase_orders(id),
  batch_id       INTEGER REFERENCES ingredient_batches(id), -- lote de origem (entrada/descarte)
  cost_cents     INTEGER NOT NULL DEFAULT 0, -- valor da movimentação ao custo dos lotes (negativo nas saídas)
  created_at     TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------
-- CARDÁPIO (produtos e ficha técnica)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL UNIQUE,
  description  TEXT,
  category     TEXT    NOT NULL,
  kind         TEXT    NOT NULL DEFAULT 'simples' CHECK (kind IN ('simples','combo')),
  sector       TEXT    NOT NULL DEFAULT 'cozinha', -- onde é preparado: cozinha, bar, sobremesas...
  price_cents  INTEGER NOT NULL CHECK (price_cents >= 0),
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);

-- Ficha técnica: quanto de cada insumo um produto consome.
CREATE TABLE IF NOT EXISTS product_ingredients (
  product_id     INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  ingredient_id  INTEGER NOT NULL REFERENCES ingredients(id),
  quantity       REAL    NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (product_id, ingredient_id)
);

-- Combos: grupos de escolha. Ex.: "Combo Executivo" = grupo "Prato" (escolha 1)
-- + grupo "Bebida" (escolha 1). Cada opção pode ter acréscimo no preço.
CREATE TABLE IF NOT EXISTS combo_groups (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  combo_id         INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name             TEXT    NOT NULL,
  choose_quantity  INTEGER NOT NULL CHECK (choose_quantity > 0),
  position         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS combo_options (
  group_id           INTEGER NOT NULL REFERENCES combo_groups(id) ON DELETE CASCADE,
  product_id         INTEGER NOT NULL REFERENCES products(id),
  extra_price_cents  INTEGER NOT NULL DEFAULT 0 CHECK (extra_price_cents >= 0),
  PRIMARY KEY (group_id, product_id)
);

-- ---------------------------------------------------------------------------
-- MESAS
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tables (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  number      INTEGER NOT NULL UNIQUE,
  seats       INTEGER NOT NULL CHECK (seats > 0),
  status      TEXT    NOT NULL DEFAULT 'livre'
              CHECK (status IN ('livre','ocupada','reservada','inativa')),
  -- Código secreto do QR code da mesa (link /mesa/<código>): o cliente pede sem login.
  qr_token    TEXT    NOT NULL UNIQUE,
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);

-- Conta da mesa: agrupa todos os pedidos feitos na mesa, do momento em que os
-- clientes sentam até pagarem. A mesa só é liberada quando a conta é paga.
CREATE TABLE IF NOT EXISTS table_bills (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id             INTEGER NOT NULL REFERENCES tables(id),
  status               TEXT    NOT NULL DEFAULT 'aberta'
                       CHECK (status IN ('aberta','paga','cancelada','unida')),
  merged_into_bill_id  INTEGER REFERENCES table_bills(id), -- status "unida": conta juntada a outra
  customer_id          INTEGER REFERENCES customers(id),
  customer_name        TEXT,
  service_fee_percent  REAL    NOT NULL DEFAULT 10, -- taxa de serviço (10% do garçom)
  discount_cents       INTEGER NOT NULL DEFAULT 0,
  notes                TEXT,
  opened_by            INTEGER REFERENCES users(id), -- garçom/usuário que abriu a conta
  opened_at            TEXT    NOT NULL,
  closed_at            TEXT
);

-- Mesas juntadas a uma conta (além da mesa principal, table_bills.table_id).
CREATE TABLE IF NOT EXISTS bill_tables (
  bill_id   INTEGER NOT NULL REFERENCES table_bills(id),
  table_id  INTEGER NOT NULL REFERENCES tables(id),
  origin_bill_id INTEGER REFERENCES table_bills(id), -- conta de onde veio ao juntar mesas (volta ao separar)
  PRIMARY KEY (bill_id, table_id)
);

-- Comandas individuais dentro da conta da mesa (ex.: uma por pessoa).
CREATE TABLE IF NOT EXISTS bill_tabs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id      INTEGER NOT NULL REFERENCES table_bills(id),
  label        TEXT    NOT NULL, -- ex.: "João", "Comanda 12"
  customer_id  INTEGER REFERENCES customers(id),
  origin_bill_id INTEGER REFERENCES table_bills(id), -- conta de onde veio ao juntar mesas (volta ao separar)
  created_at   TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------
-- PEDIDOS
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  type                 TEXT    NOT NULL CHECK (type IN ('mesa','balcao','delivery')),
  status               TEXT    NOT NULL DEFAULT 'aberto'
                       CHECK (status IN ('aberto','em_preparo','pronto','entregue','fechado','cancelado')),
  table_id             INTEGER REFERENCES tables(id),
  bill_id              INTEGER REFERENCES table_bills(id), -- conta da mesa (só pedidos de mesa)
  tab_id               INTEGER REFERENCES bill_tabs(id),   -- comanda individual (opcional)
  customer_id          INTEGER REFERENCES customers(id),
  customer_name        TEXT,
  customer_phone       TEXT,
  -- Delivery: apenas registrado. A logística de entrega é feita fora do sistema.
  delivery_address     TEXT,
  delivery_fee_cents   INTEGER NOT NULL DEFAULT 0,
  service_fee_percent  REAL    NOT NULL DEFAULT 0, -- na mesa, a taxa de serviço fica na conta (table_bills)
  discount_cents       INTEGER NOT NULL DEFAULT 0,
  notes                TEXT,
  cancel_reason        TEXT,
  -- 'cliente' = feito pelo cliente (QR code da mesa ou cardápio online); espera a equipe
  -- confirmar (enviar à cozinha).
  source               TEXT    NOT NULL DEFAULT 'equipe' CHECK (source IN ('equipe','cliente')),
  -- Pedido online (cardápio, delivery/retirada): gorjeta, cupom, como o cliente quer pagar na
  -- entrega/retirada, troco e o código secreto para ele acompanhar o pedido sem conta.
  tip_cents            INTEGER NOT NULL DEFAULT 0 CHECK (tip_cents >= 0),
  coupon_id            INTEGER REFERENCES coupons(id),
  -- Condições do cupom quando o cliente pediu (mudar o cupom depois não mexe neste pedido).
  coupon_kind          TEXT CHECK (coupon_kind IN ('percent','fixed')),
  coupon_value         INTEGER CHECK (coupon_value >= 0),
  coupon_min_cents     INTEGER CHECK (coupon_min_cents >= 0),
  payment_preference   TEXT CHECK (payment_preference IN ('pix','dinheiro','cartao')),
  change_for_cents     INTEGER CHECK (change_for_cents > 0),
  tracking_code        TEXT UNIQUE,
  created_by           INTEGER REFERENCES users(id), -- garçom/usuário que lançou o pedido
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  closed_at            TEXT
);

-- Cada item tem seu próprio status de preparo e a hora de cada etapa.
-- Combo: o item "pai" carrega o preço; as escolhas viram itens "filhos"
-- (parent_item_id) com preço 0, que são os que a cozinha prepara.
CREATE TABLE IF NOT EXISTS order_items (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id          INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id        INTEGER NOT NULL REFERENCES products(id),
  parent_item_id    INTEGER REFERENCES order_items(id) ON DELETE CASCADE,
  combo_group_id    INTEGER REFERENCES combo_groups(id),
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents  INTEGER NOT NULL, -- "foto" do preço no momento do pedido
  notes             TEXT,             -- ex.: "sem cebola"
  status            TEXT    NOT NULL DEFAULT 'pendente'
                    CHECK (status IN ('pendente','na_fila','em_preparo','pronto','entregue','cancelado')),
  send_batch        INTEGER,          -- nº do envio para a cozinha (comanda 1, 2, 3...)
  stock_consumed    INTEGER NOT NULL DEFAULT 0, -- 1 = insumos já baixados do estoque
  cancel_reason     TEXT,
  created_at        TEXT    NOT NULL,
  sent_at           TEXT,             -- enviado para a cozinha (entrou na fila)
  started_at        TEXT,             -- começou a ser preparado
  ready_at          TEXT,             -- ficou pronto
  delivered_at      TEXT,             -- entregue ao cliente
  canceled_at       TEXT
);

-- ---------------------------------------------------------------------------
-- FINANCEIRO
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- FIDELIDADE (cartão carimbo: a cada N compras, um prêmio)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loyalty_settings (
  id                 INTEGER PRIMARY KEY CHECK (id = 1), -- uma linha só
  active             INTEGER NOT NULL DEFAULT 0,
  stamps_required    INTEGER NOT NULL DEFAULT 10 CHECK (stamps_required BETWEEN 2 AND 50),
  min_purchase_cents INTEGER NOT NULL DEFAULT 0, -- valor mínimo da compra para ganhar carimbo
  reward_product_id  INTEGER REFERENCES products(id), -- o que o cliente ganha
  reward_valid_days  INTEGER, -- prêmio vence N dias depois de liberado (NULL = não vence)
  updated_at         TEXT    NOT NULL
);
INSERT OR IGNORE INTO loyalty_settings (id, updated_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TABLE IF NOT EXISTS loyalty_rewards (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id    INTEGER NOT NULL REFERENCES customers(id),
  product_id     INTEGER NOT NULL REFERENCES products(id),
  status         TEXT    NOT NULL DEFAULT 'disponivel' CHECK (status IN ('disponivel','resgatado')),
  expires_at     TEXT,  -- YYYY-MM-DD
  order_id       INTEGER REFERENCES orders(id),      -- pedido em que foi resgatado
  order_item_id  INTEGER REFERENCES order_items(id),
  created_at     TEXT    NOT NULL,
  redeemed_at    TEXT
);

CREATE TABLE IF NOT EXISTS loyalty_stamps (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id  INTEGER NOT NULL REFERENCES customers(id),
  order_id     INTEGER REFERENCES orders(id),      -- venda de balcão/delivery
  bill_id      INTEGER REFERENCES table_bills(id), -- conta de mesa
  amount_cents INTEGER NOT NULL,
  reward_id    INTEGER REFERENCES loyalty_rewards(id), -- preenchido quando o cartão completa
  created_at   TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------
-- COMPRAS
-- ---------------------------------------------------------------------------
-- rascunho -> enviado -> recebido  (ou cancelado antes de receber)
CREATE TABLE IF NOT EXISTS purchase_orders (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id     INTEGER NOT NULL REFERENCES suppliers(id),
  status          TEXT    NOT NULL DEFAULT 'rascunho'
                  CHECK (status IN ('rascunho','enviado','recebido','cancelado')),
  expected_date   TEXT,             -- previsão de entrega (YYYY-MM-DD)
  invoice_number  TEXT,             -- número da nota fiscal do fornecedor
  notes           TEXT,
  payable_id      INTEGER REFERENCES payables(id),
  cancel_reason   TEXT,
  created_by      INTEGER REFERENCES users(id),
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL,
  sent_at         TEXT,
  received_at     TEXT,
  canceled_at     TEXT
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_order_id  INTEGER NOT NULL REFERENCES purchase_orders(id),
  ingredient_id      INTEGER NOT NULL REFERENCES ingredients(id),
  quantity           REAL    NOT NULL CHECK (quantity > 0), -- na unidade da compra
  unit               TEXT    NOT NULL,                      -- unidade da compra (kg, caixa, fardo...)
  factor             REAL    NOT NULL,                      -- quanto 1 unidade da compra vale no estoque
  unit_price_cents   INTEGER NOT NULL CHECK (unit_price_cents >= 0), -- preço por unidade da compra
  received_quantity  REAL,                                  -- preenchido no recebimento
  received_price_cents INTEGER,
  expires_at         TEXT,
  batch_code         TEXT
);

-- ---------------------------------------------------------------------------
-- FINANCEIRO
-- ---------------------------------------------------------------------------
-- Formas de pagamento configuráveis: taxa da maquininha e prazo para o dinheiro cair.
CREATE TABLE IF NOT EXISTS payment_methods (
  code               TEXT    PRIMARY KEY,        -- ex.: pix, cartao_credito, vale_refeicao
  name               TEXT    NOT NULL,
  fee_percent        REAL    NOT NULL DEFAULT 0 CHECK (fee_percent >= 0 AND fee_percent < 100),
  settlement_days    INTEGER,                    -- dias até cair na conta; NULL = data informada no pagamento
  is_cash            INTEGER NOT NULL DEFAULT 0, -- entra na gaveta do caixa (dinheiro)
  requires_customer  INTEGER NOT NULL DEFAULT 0, -- exige cliente identificado (fiado)
  active             INTEGER NOT NULL DEFAULT 1,
  position           INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT    NOT NULL,
  updated_at         TEXT    NOT NULL
);
INSERT OR IGNORE INTO payment_methods (code, name, fee_percent, settlement_days, is_cash, requires_customer, position, created_at, updated_at) VALUES
  ('dinheiro',       'Dinheiro',           0,    0,    1, 0, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('pix',            'Pix',                0,    0,    0, 0, 2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('cartao_debito',  'Cartão de débito',   1.5,  1,    0, 0, 3, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('cartao_credito', 'Cartão de crédito',  3.5,  30,   0, 0, 4, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('fiado',          'Fiado',              0,    30,   0, 1, 5, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('outros',         'Outros',             0,    NULL, 0, 0, 6, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Caixa: um turno de cada vez. Toda venda é registrada no caixa aberto.
CREATE TABLE IF NOT EXISTS cash_sessions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  status            TEXT    NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','fechado')),
  opening_cents     INTEGER NOT NULL CHECK (opening_cents >= 0), -- troco inicial
  expected_cents    INTEGER,  -- dinheiro que deveria estar na gaveta (calculado no fechamento)
  counted_cents     INTEGER,  -- dinheiro contado no fechamento
  difference_cents  INTEGER,  -- contado - esperado (negativo = falta)
  notes             TEXT,
  opened_by         INTEGER REFERENCES users(id),
  opened_at         TEXT    NOT NULL,
  closed_by         INTEGER REFERENCES users(id),
  closed_at         TEXT
);
-- Só um caixa aberto por vez
CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_one_open ON cash_sessions(status) WHERE status = 'aberto';

-- Movimentos do caixa: vendas (todas as formas), recebimentos de fiado, sangrias e suprimentos.
CREATE TABLE IF NOT EXISTS cash_movements (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      INTEGER NOT NULL REFERENCES cash_sessions(id),
  type            TEXT    NOT NULL CHECK (type IN ('venda','recebimento','sangria','suprimento')),
  payment_method  TEXT    REFERENCES payment_methods(code),
  amount_cents    INTEGER NOT NULL CHECK (amount_cents > 0),
  description     TEXT,
  receivable_id   INTEGER REFERENCES receivables(id),
  user_id         INTEGER REFERENCES users(id),
  created_at      TEXT    NOT NULL
);

-- Contas recorrentes (aluguel, energia, salários...): modelos que geram uma conta a pagar por mês.
CREATE TABLE IF NOT EXISTS recurring_payables (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  description   TEXT    NOT NULL,
  supplier_id   INTEGER REFERENCES suppliers(id),
  category      TEXT    NOT NULL,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  day_of_month  INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31), -- 31 = último dia do mês
  start_month   TEXT    NOT NULL, -- YYYY-MM
  end_month     TEXT,             -- YYYY-MM (opcional)
  active        INTEGER NOT NULL DEFAULT 1,
  notes         TEXT,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS payables (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  description   TEXT    NOT NULL,
  supplier      TEXT,
  supplier_id   INTEGER REFERENCES suppliers(id),
  purchase_order_id INTEGER REFERENCES purchase_orders(id),
  recurring_id  INTEGER REFERENCES recurring_payables(id),
  reference_month TEXT, -- YYYY-MM, para contas geradas por recorrência
  category      TEXT    NOT NULL
                CHECK (category IN ('fornecedor','aluguel','energia','agua','gas','salario','imposto','manutencao','outros')),
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  due_date      TEXT    NOT NULL, -- YYYY-MM-DD
  status        TEXT    NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','paga','cancelada')),
  paid_at       TEXT,    -- quando o pagamento foi registrado no sistema
  -- Detalhes do pagamento (quitação): forma, quem registrou, valor e data reais, comprovante.
  paid_method   TEXT CHECK (paid_method IN ('pix','boleto','transferencia','cartao','dinheiro_caixa','dinheiro','outros')),
  paid_by       INTEGER REFERENCES users(id),
  paid_amount_cents INTEGER CHECK (paid_amount_cents > 0), -- o que saiu de fato (com juros/multa ou desconto)
  paid_date     TEXT,    -- YYYY-MM-DD, dia em que foi pago de fato (pode ser antes do registro)
  payment_reference TEXT, -- comprovante: autenticação, id do Pix, nº do documento
  payment_notes TEXT,
  cash_movement_id INTEGER REFERENCES cash_movements(id), -- saída do caixa (pago com dinheiro da gaveta)
  notes         TEXT,
  -- Cancelamento (só dono/gerente, com motivo): quem, quando e por quê.
  canceled_by   INTEGER REFERENCES users(id),
  canceled_at   TEXT,
  cancel_reason TEXT,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS receivables (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  description     TEXT    NOT NULL,
  order_id        INTEGER REFERENCES orders(id),      -- pagamento de pedido de balcão/delivery
  bill_id         INTEGER REFERENCES table_bills(id), -- pagamento de conta de mesa
  tab_id          INTEGER REFERENCES bill_tabs(id),   -- pagamento de uma comanda individual
  origin_bill_id  INTEGER REFERENCES table_bills(id), -- conta de onde veio ao juntar mesas (volta ao separar)
  customer_id     INTEGER REFERENCES customers(id),
  payment_method  TEXT    NOT NULL REFERENCES payment_methods(code),
  amount_cents    INTEGER NOT NULL CHECK (amount_cents > 0), -- valor bruto pago pelo cliente
  fee_cents       INTEGER NOT NULL DEFAULT 0,                -- taxa da forma de pagamento
  net_cents       INTEGER NOT NULL,                          -- o que de fato entra (bruto - taxa)
  cash_session_id INTEGER REFERENCES cash_sessions(id),     -- caixa em que a venda foi registrada
  due_date        TEXT    NOT NULL, -- YYYY-MM-DD (data prevista de recebimento)
  status          TEXT    NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','recebida','cancelada')),
  received_at     TEXT,
  customer_name   TEXT,
  notes           TEXT,
  -- Cancelamento (só dono/gerente, com motivo): quem, quando e por quê.
  canceled_by     INTEGER REFERENCES users(id),
  canceled_at     TEXT,
  cancel_reason   TEXT,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_status       ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_bill         ON orders(bill_id);
CREATE INDEX IF NOT EXISTS idx_orders_closed       ON orders(status, closed_at);
CREATE INDEX IF NOT EXISTS idx_orders_created      ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_bills_table         ON table_bills(table_id, status);
CREATE INDEX IF NOT EXISTS idx_bills_closed        ON table_bills(status, closed_at);
CREATE INDEX IF NOT EXISTS idx_bills_opened        ON table_bills(opened_at);
CREATE INDEX IF NOT EXISTS idx_bills_customer      ON table_bills(customer_id);
CREATE INDEX IF NOT EXISTS idx_tabs_bill           ON bill_tabs(bill_id);
CREATE INDEX IF NOT EXISTS idx_tabs_customer       ON bill_tabs(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer     ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_coupon       ON orders(coupon_id) WHERE coupon_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stamps_customer     ON loyalty_stamps(customer_id);
CREATE INDEX IF NOT EXISTS idx_stamps_reward       ON loyalty_stamps(reward_id);
CREATE INDEX IF NOT EXISTS idx_rewards_customer    ON loyalty_rewards(customer_id);
CREATE INDEX IF NOT EXISTS idx_rewards_order       ON loyalty_rewards(order_id);
CREATE INDEX IF NOT EXISTS idx_rewards_item        ON loyalty_rewards(order_item_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order   ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_status  ON order_items(status);
CREATE INDEX IF NOT EXISTS idx_movements_ingredient ON ingredient_movements(ingredient_id);
CREATE INDEX IF NOT EXISTS idx_movements_type_date ON ingredient_movements(type, created_at);
CREATE INDEX IF NOT EXISTS idx_cash_mov_session    ON cash_movements(session_id);
CREATE INDEX IF NOT EXISTS idx_payables_due        ON payables(status, due_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payables_recurring ON payables(recurring_id, reference_month) WHERE recurring_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_batches_fefo        ON ingredient_batches(ingredient_id, remaining, expires_at);
CREATE INDEX IF NOT EXISTS idx_po_items            ON purchase_order_items(purchase_order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_parent  ON order_items(parent_item_id);
CREATE INDEX IF NOT EXISTS idx_receivables_due     ON receivables(status, due_date);
CREATE INDEX IF NOT EXISTS idx_receivables_bill    ON receivables(bill_id);
CREATE INDEX IF NOT EXISTS idx_receivables_order   ON receivables(order_id);
CREATE INDEX IF NOT EXISTS idx_receivables_customer ON receivables(customer_id);
CREATE INDEX IF NOT EXISTS idx_receivables_tab     ON receivables(tab_id);
`;
