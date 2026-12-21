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
  const receivables = new ReceivablesService(db);
  const payables = new PayablesService(db);
  const orders = new OrdersService(db, { ingredients, products, tables, receivables, customers });
  const bills = new BillsService(db, { tables, orders, receivables, customers });
  const suppliers = new SuppliersService(db);
  const purchases = new PurchasesService(db, { ingredients, suppliers, payables });
  const reports = new ReportsService(db);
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
    suppliers,
    purchases,
    reports,
  };
}

export type Services = ReturnType<typeof createServices>;
