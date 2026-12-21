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
  children: OrderItem[];
}

export interface Order {
  id: number;
  type: OrderType;
  status: OrderStatus;
  tableId: number | null;
  billId: number | null;
  customerName: string | null;
  items: OrderItem[];
  totals: { totalCents: number };
  createdAt: string;
}

export interface Bill {
  id: number;
  tableNumber: number;
  tables: { id: number; number: number; main: boolean }[];
  customerName: string | null;
  orders: Order[];
  pendingOrderIds: number[];
  totals: { totalCents: number; paidCents: number; remainingCents: number };
  openedAt: string;
}

export interface RestaurantTable {
  id: number;
  number: number;
  status: "livre" | "ocupada" | "reservada" | "inativa";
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
