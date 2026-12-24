import type { Database } from "./db/connection.js";
import { IngredientsService } from "./modules/ingredients/ingredients.service.js";
import { ProductsService } from "./modules/products/products.service.js";
import { TablesService } from "./modules/tables/tables.service.js";
import { OrdersService } from "./modules/orders/orders.service.js";
import { PayablesService } from "./modules/payables/payables.service.js";
import { OnlineOrdersService } from "./modules/online/online.service.js";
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
import { AuditService } from "./modules/audit/audit.service.js";
import { PrivacyService } from "./modules/privacy/privacy.service.js";

/**
 * Monta todos os serviços sobre um mesmo banco. É o único lugar que sabe
 * como as peças se conectam (injeção de dependência "manual").
 */
export function createServices(db: Database) {
  const audit = new AuditService(db);
  const users = new UsersService(db, { audit });
  const customers = new CustomersService(db, { audit });
  const ingredients = new IngredientsService(db, { audit });
  const products = new ProductsService(db, { audit });
  const tables = new TablesService(db, { audit });
  const paymentMethods = new PaymentMethodsService(db, { audit });
  const cash = new CashService(db, { paymentMethods, audit });
  const receivables = new ReceivablesService(db, { paymentMethods, cash, audit });
  const payables = new PayablesService(db, { audit, cash });
  const recurringPayables = new RecurringPayablesService(db, { payables });
  const loyalty = new LoyaltyService(db, { products, customers, audit });
  const orders = new OrdersService(db, { ingredients, products, tables, receivables, customers, loyalty, audit });
  const bills = new BillsService(db, { tables, orders, receivables, customers, loyalty, audit });
  const suppliers = new SuppliersService(db);
  const purchases = new PurchasesService(db, { ingredients, suppliers, payables });
  const reports = new ReportsService(db, { orders, bills });
  const privacy = new PrivacyService(db, { customers, audit, users });
  const online = new OnlineOrdersService(db, { orders, products, audit });
  return {
    audit,
    privacy,
    online,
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
