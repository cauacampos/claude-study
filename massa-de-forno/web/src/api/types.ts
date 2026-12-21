/** Tipos das respostas da API usados pelas telas (só os campos que as telas leem). */

export type Role = "dono" | "gerente" | "caixa" | "garcom" | "cozinha";

export interface User {
  id: number;
  name: string;
  username: string;
  role: Role;
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
  user: User;
}

export type OrderType = "mesa" | "balcao" | "delivery";
export type OrderStatus = "aberto" | "em_preparo" | "pronto" | "entregue" | "fechado" | "cancelado";

export interface OrderItem {
  id: number;
  productName: string;
  quantity: number;
  status: string;
  /** Valor cobrado (0 se cancelado e nos itens de dentro de um combo). */
  totalCents: number;
  notes: string | null;
  children: OrderItem[];
}

export interface OrderTotals {
  subtotalCents: number;
  serviceFeeCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  totalCents: number;
}

export interface Order {
  id: number;
  type: OrderType;
  status: OrderStatus;
  tableId: number | null;
  billId: number | null;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  notes?: string | null;
  /** "cliente" = feito pelo QR code da mesa (espera o garçom confirmar). */
  source: "equipe" | "cliente";
  items: OrderItem[];
  totals: OrderTotals;
  createdAt: string;
}

/** Parte da conta: uma comanda individual ou o "geral" (pedidos sem comanda). */
export interface BillPart {
  tabId: number | null;
  label: string;
  customerId: number | null;
  orderIds: number[];
  totalCents: number;
  paidCents: number;
  remainingCents: number;
}

export interface Bill {
  id: number;
  tableId: number;
  tableNumber: number;
  tables: { id: number; number: number; main: boolean }[];
  status: "aberta" | "paga" | "cancelada" | "unida";
  customerId: number | null;
  customerName: string | null;
  serviceFeePercent: number;
  notes: string | null;
  orders: Order[];
  pendingOrderIds: number[];
  parts: BillPart[];
  totals: {
    subtotalCents: number;
    serviceFeeCents: number;
    discountCents: number;
    totalCents: number;
    paidCents: number;
    remainingCents: number;
  };
  openedAt: string;
}

export interface PaymentMethod {
  code: string;
  name: string;
  feePercent: number;
  /** Dias até o dinheiro cair; null = a data é informada em cada pagamento. */
  settlementDays: number | null;
  isCash: boolean;
  requiresCustomer: boolean;
  active: boolean;
}

export interface PaymentInput {
  method: string;
  amountCents: number;
  dueDate?: string;
}

export interface CashSession {
  id: number;
  status: "aberto" | "fechado";
  openingCents: number;
  openedAt: string;
  totals: {
    byPaymentMethod: Record<string, number>;
    salesCents: number;
    expectedCashCents: number;
    countedCents: number | null;
    differenceCents: number | null;
  };
}

export interface LoyaltyReward {
  id: number;
  productName: string;
  expiresAt: string | null;
}

export type TableStatus = "livre" | "ocupada" | "reservada" | "inativa";

export interface RestaurantTable {
  id: number;
  number: number;
  seats: number;
  status: TableStatus;
  /** Conta aberta (mesa juntada aponta para a conta da principal). */
  openBillId: number | null;
}

export interface Ingredient {
  id: number;
  name: string;
  unit: string;
  stockQuantity: number;
  minStock: number;
  nextExpiry: string | null;
}

export interface Summary {
  sales: {
    closedSales: number;
    revenueCents: number;
    averageTicketCents: number;
  };
}

export interface ProductRanking {
  productId: number;
  productName: string;
  quantity: number;
  revenueCents: number;
  abcClass: "A" | "B" | "C";
}

/** Usuário como a lista de /users devolve. */
export interface StaffUser extends User {
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface ComboOption {
  productId: number;
  productName: string;
  extraPriceCents: number;
}

export interface ComboGroup {
  id: number;
  name: string;
  chooseQuantity: number;
  options: ComboOption[];
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  category: string;
  kind: "simples" | "combo";
  priceCents: number;
  active: boolean;
  comboGroups: ComboGroup[];
}

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  addressNotes: string | null;
}

/** Cardápio aberto ao público (GET /public/menu): sem custo, ficha técnica ou setor. */
export interface PublicMenuItem {
  id: number;
  name: string;
  description: string | null;
  category: string;
  kind: "simples" | "combo";
  priceCents: number;
  comboGroups: {
    id: number;
    name: string;
    chooseQuantity: number;
    options: { productId: number; name: string; extraPriceCents: number }[];
  }[];
}

/** Situação do pedido do QR code como o cliente vê. */
export type CustomerOrderStatus = "aguardando" | "na_cozinha" | "pronto" | "entregue" | "fechado" | "recusado";

/** Pedido do QR code (POST/GET /public/tables/:código/orders). */
export interface CustomerOrder {
  id: number;
  status: CustomerOrderStatus;
  items: { name: string; quantity: number; choices: string[]; notes: string | null }[];
  totalCents: number;
  createdAt: string;
}

/** QR code de uma mesa (só dono/gerente). */
export interface TableQrCode {
  tableId: number;
  number: number;
  status: "livre" | "ocupada" | "reservada" | "inativa";
  qrToken: string;
}

export type KitchenItemStatus = "na_fila" | "em_preparo" | "pronto";

/** Item na fila da cozinha (GET /kitchen/queue). */
export interface KitchenEntry {
  itemId: number;
  orderId: number;
  orderType: OrderType;
  tableNumber: number | null;
  customerName: string | null;
  productName: string;
  comboName: string | null;
  quantity: number;
  notes: string | null;
  orderNotes: string | null;
  sector: string;
  status: KitchenItemStatus;
  sendBatch: number | null;
  sentAt: string;
  statusSince: string;
}
