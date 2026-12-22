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
  /** Aparelho conhecido: mandar no próximo login deste usuário. */
  deviceToken: string;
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

export interface CashMovement {
  id: number;
  type: "venda" | "recebimento" | "sangria" | "suprimento";
  paymentMethod: string | null;
  amountCents: number;
  description: string | null;
  createdAt: string;
}

export interface CashSession {
  id: number;
  status: "aberto" | "fechado";
  openingCents: number;
  openedAt: string;
  closedAt?: string | null;
  notes?: string | null;
  totals: {
    byPaymentMethod: Record<string, number>;
    salesCents: number;
    receiptsCents?: number;
    withdrawalsCents?: number;
    depositsCents?: number;
    expectedCashCents: number;
    countedCents: number | null;
    differenceCents: number | null;
  };
  movements?: CashMovement[];
}

export interface Receivable {
  id: number;
  description: string;
  orderId: number | null;
  billId: number | null;
  paymentMethod: string;
  amountCents: number;
  feeCents: number;
  netCents: number;
  dueDate: string;
  status: "pendente" | "recebida" | "cancelada";
  overdue: boolean;
  receivedAt: string | null;
  customerName: string | null;
  notes: string | null;
}

export const PAYABLE_CATEGORIES = ["fornecedor", "aluguel", "energia", "agua", "gas", "salario", "imposto", "manutencao", "outros"] as const;
export type PayableCategory = (typeof PAYABLE_CATEGORIES)[number];

export interface Payable {
  id: number;
  description: string;
  supplier: string | null;
  supplierId: number | null;
  purchaseOrderId: number | null;
  recurringId: number | null;
  referenceMonth: string | null;
  category: PayableCategory;
  amountCents: number;
  dueDate: string;
  status: "pendente" | "paga" | "cancelada";
  overdue: boolean;
  paidAt: string | null;
  notes: string | null;
}

export interface RecurringPayable {
  id: number;
  description: string;
  supplierId: number | null;
  category: PayableCategory;
  amountCents: number;
  dayOfMonth: number;
  startMonth: string;
  endMonth: string | null;
  active: boolean;
  notes: string | null;
  lastGeneratedMonth: string | null;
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

export interface IngredientUnit {
  name: string;
  /** Quanto 1 unidade vale na unidade de estoque. */
  factor: number;
}

export interface Ingredient {
  id: number;
  name: string;
  unit: string;
  stockQuantity: number;
  minStock: number;
  maxStock: number | null;
  costPerUnitCents: number;
  preferredSupplierId: number | null;
  purchaseUnit: string | null;
  units: IngredientUnit[];
  nextExpiry: string | null;
  active: boolean;
  lowStock: boolean;
}

export type MovementType = "entrada" | "saida" | "ajuste" | "consumo";

export interface IngredientMovement {
  id: number;
  type: MovementType;
  quantity: number;
  reason: string | null;
  orderId: number | null;
  purchaseOrderId: number | null;
  costCents: number;
  createdAt: string;
}

export interface Batch {
  id: number;
  ingredientId: number;
  ingredientName: string;
  unit: string;
  code: string | null;
  quantity: number;
  remaining: number;
  expiresAt: string | null;
  expired: boolean;
  daysToExpire: number | null;
  unitCostCents: number;
}

export interface Supplier {
  id: number;
  name: string;
  phone: string | null;
  paymentTermDays: number;
  leadTimeDays: number;
  active: boolean;
}

export type PurchaseStatus = "rascunho" | "enviado" | "recebido" | "cancelado";

export interface PurchaseItem {
  id: number;
  ingredientId: number;
  ingredientName: string;
  stockUnit: string;
  quantity: number;
  unit: string;
  factor: number;
  stockQuantity: number;
  unitPriceCents: number;
  totalCents: number;
  receivedQuantity: number | null;
  receivedPriceCents: number | null;
  receivedTotalCents: number | null;
  expiresAt: string | null;
  batchCode: string | null;
}

export interface PurchaseOrder {
  id: number;
  supplierId: number;
  supplierName: string;
  status: PurchaseStatus;
  expectedDate: string | null;
  invoiceNumber: string | null;
  notes: string | null;
  cancelReason: string | null;
  items: PurchaseItem[];
  totalCents: number;
  receivedTotalCents: number | null;
  createdAt: string;
  sentAt: string | null;
}

export interface ShoppingListItem {
  ingredientId: number;
  ingredientName: string;
  stockUnit: string;
  stockQuantity: number;
  minStock: number;
  targetStock: number;
  incomingQuantity: number;
  neededQuantity: number;
  suggestedQuantity: number;
  purchaseUnit: string;
  estimatedCostCents: number;
}

export interface ShoppingList {
  groups: { supplierId: number | null; supplierName: string | null; items: ShoppingListItem[]; estimatedTotalCents: number }[];
  estimatedTotalCents: number;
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
  category: string;
  quantity: number;
  revenueCents: number;
  /** % do faturamento de produtos e o acumulado (base da curva ABC). */
  sharePercent: number;
  cumulativePercent: number;
  abcClass: "A" | "B" | "C";
}

/** Usuário como a lista de /users devolve. */
export interface StaffUser extends User {
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/** Rede com o login bloqueado por muitas tentativas (GET /users/blocked-networks). */
export interface BlockedNetwork {
  ip: string;
  lockedUntil: string;
  /** É a rede deste aparelho (provavelmente o Wi-Fi do restaurante). */
  current: boolean;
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
