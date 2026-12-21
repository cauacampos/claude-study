import type { Database } from "./db/connection.js";
import { IngredientsService } from "./modules/ingredients/ingredients.service.js";
import { ProductsService } from "./modules/products/products.service.js";
import { TablesService } from "./modules/tables/tables.service.js";
import { OrdersService } from "./modules/orders/orders.service.js";
import { PayablesService } from "./modules/payables/payables.service.js";
import { ReceivablesService } from "./modules/receivables/receivables.service.js";
import { BillsService } from "./modules/bills/bills.service.js";
import { UsersService } from "./modules/users/users.service.js";
import { CustomersService } from "./modules/customers/customers.service.js";
import { SuppliersService } from "./modules/suppliers/suppliers.service.js";
import { PurchasesService } from "./modules/purchases/purchases.service.js";
import { PaymentMethodsService } from "./modules/payment-methods/payment-methods.service.js";
import { CashService } from "./modules/cash/cash.service.js";
import { RecurringPayablesService } from "./modules/payables/recurring.service.js";
import { LoyaltyService } from "./modules/loyalty/loyalty.service.js";
import { ReportsService } from "./modules/reports/reports.service.js";

/**
 * Monta todos os serviços sobre um mesmo banco. É o único lugar que sabe
 * como as peças se conectam (injeção de dependência "manual").
 */
export function createServices(db: Database) {
  const users = new UsersService(db);
  const customers = new CustomersService(db);
  const ingredients = new IngredientsService(db);
  const products = new ProductsService(db);
  const tables = new TablesService(db);
  const paymentMethods = new PaymentMethodsService(db);
  const cash = new CashService(db, { paymentMethods });
  const receivables = new ReceivablesService(db, { paymentMethods, cash });
  const payables = new PayablesService(db);
  const recurringPayables = new RecurringPayablesService(db, { payables });
  const loyalty = new LoyaltyService(db, { products, customers });
  const orders = new OrdersService(db, { ingredients, products, tables, receivables, customers, loyalty });
  const bills = new BillsService(db, { tables, orders, receivables, customers, loyalty });
  const suppliers = new SuppliersService(db);
  const purchases = new PurchasesService(db, { ingredients, suppliers, payables });
  const reports = new ReportsService(db, { orders, bills });
  return {
    users,
    customers,
    ingredients,
    products,
    tables,
    orders,
    bills,
    payables,
    receivables,
    paymentMethods,
    cash,
    recurringPayables,
    suppliers,
    purchases,
    loyalty,
    reports,
  };
}

export type Services = ReturnType<typeof createServices>;
