import * as fs from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { ALL_ENTITIES } from '../../src/domain/entities';
import { Tenant } from '../../src/domain/entities/tenant.entity';
import { User, UserRole } from '../../src/domain/entities/user.entity';
import { Client } from '../../src/domain/entities/client.entity';
import { Product } from '../../src/domain/entities/product.entity';
import { StockMove, StockMoveType } from '../../src/domain/entities/stock-move.entity';
import { BankAccount } from '../../src/domain/entities/bank-account.entity';
import { TenantFiscalRange, FiscalDocType } from '../../src/domain/entities/tenant-fiscal-range.entity';
import { CashShift } from '../../src/domain/entities/cash-shift.entity';
import { CashShiftStatusEnum } from '../../src/domain/constants/domain.constants';

export interface TestDbConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

export function getTestDbConfig(): TestDbConfig {
  const database = process.env.TEST_DB_NAME || 'ari_erp_test';
  // Hard safety guard: never allow integration tests to drop schema on non-test DB
  if (!database.toLowerCase().endsWith('_test')) {
    throw new Error(
      `Refusing to run destructive integration tests against database "${database}". TEST_DB_NAME must end with "_test".`,
    );
  }

  return {
    host: process.env.TEST_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.TEST_DB_PORT || process.env.DB_PORT || 5444),
    username: process.env.TEST_DB_USER || process.env.DB_USER || 'ari_admin',
    password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD || 'ari_password_2026',
    database,
  };
}

export async function createTestDataSource(): Promise<DataSource> {
  const cfg = getTestDbConfig();
  const dataSource = new DataSource({
    type: 'postgres',
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    password: cfg.password,
    database: cfg.database,
    entities: ALL_ENTITIES,
    synchronize: false,
    logging: false,
  });

  await dataSource.initialize();
  return dataSource;
}

export interface MigrationRunReport {
  totalFiles: number;
  applied: string[];
  notices: Array<{ file: string; message: string }>;
}

/**
 * Resets the test database public schema and runs all SQL migrations in numeric order,
 * mirroring production DatabaseMigrationService startup behavior.
 */
export async function resetAndMigrateTestDatabase(dataSource: DataSource): Promise<MigrationRunReport> {
  const cfg = getTestDbConfig();
  if (!cfg.database.toLowerCase().endsWith('_test')) {
    throw new Error('Safety check failed: refusing to reset non-test database.');
  }

  const queryRunner = dataSource.createQueryRunner();
  await queryRunner.connect();
  try {
    await queryRunner.query('DROP SCHEMA IF EXISTS public CASCADE;');
    await queryRunner.query('CREATE SCHEMA public;');
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS "pgcrypto";');
  } finally {
    await queryRunner.release();
  }

  const migrationsDir = path.join(
    process.cwd(),
    'src',
    'infrastructure',
    'persistence',
    'typeorm',
    'migrations',
  );

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  const applied: string[] = [];
  const notices: Array<{ file: string; message: string }> = [];

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    if (!sql || !sql.trim()) continue;

    const qr = dataSource.createQueryRunner();
    await qr.connect();
    try {
      await qr.query(sql);
      applied.push(file);
    } catch (err: any) {
      notices.push({ file, message: err?.message || String(err) });
    } finally {
      await qr.release();
    }
  }

  return { totalFiles: files.length, applied, notices };
}

export async function seedTenantAndOwner(
  dataSource: DataSource,
  suffix: string,
): Promise<{ tenant: Tenant; owner: User }> {
  const tenant = await dataSource.manager.save(
    Tenant,
    new Tenant({
      company_name: `Empresa Test ${suffix}`,
      tax_id: `J-${Math.floor(10000000 + Math.random() * 89999999)}-${suffix.slice(0, 1)}`,
      plan_type: 'CORPORATIVO',
      trial_expires_at: new Date('2099-12-31'),
      is_active: true,
      plan_is_active: true,
      settings: { allow_negative_stock: false },
    }),
  );

  const owner = await dataSource.manager.save(
    User,
    new User({
      tenant_id: tenant.id,
      full_name: `Owner ${suffix}`,
      username: `owner_${suffix.toLowerCase()}_${Date.now()}`,
      email: `owner-${suffix.toLowerCase()}-${Date.now()}@test.local`,
      password_hash: 'integration-test-placeholder-hash',
      role: UserRole.OWNER,
      is_active: true,
      failed_login_attempts: 0,
      is_temporary_password: false,
    }),
  );

  return { tenant, owner };
}

export async function seedClient(
  dataSource: DataSource,
  tenantId: string,
  name = 'Cliente Integración C.A.',
): Promise<Client> {
  const client = Object.assign(new Client(), {
    tenant_id: tenantId,
    name,
    tax_id: `J-${Math.floor(10000000 + Math.random() * 89999999)}-0`,
    address: 'Av. Principal',
  });
  return dataSource.manager.save(Client, client);
}

export async function seedProductWithStock(
  dataSource: DataSource,
  tenantId: string,
  userId: string,
  opts?: { name?: string; sku?: string; priceUsd?: number; costUsd?: number; initialStock?: number },
): Promise<Product> {
  const product = await dataSource.manager.save(
    Product,
    new Product({
      tenant_id: tenantId,
      sku: opts?.sku || `SKU-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: opts?.name || 'Producto Integración',
      cost_usd: opts?.costUsd ?? 10,
      price_usd: opts?.priceUsd ?? 25,
      tax_rate: 16,
      product_type: 'SIMPLE',
    }),
  );

  const initialStock = opts?.initialStock ?? 50;
  if (initialStock > 0) {
    await dataSource.manager.save(
      StockMove,
      new StockMove({
        tenant_id: tenantId,
        product_id: product.id,
        type: StockMoveType.PURCHASE,
        quantity: initialStock,
        cost_at_time: product.cost_usd,
        source_type: 'INITIAL_SEED',
        created_by_user_id: userId,
      }),
    );
  }

  return product;
}

export async function seedInvoiceFiscalRange(
  dataSource: DataSource,
  tenantId: string,
): Promise<TenantFiscalRange> {
  return dataSource.manager.save(
    TenantFiscalRange,
    new TenantFiscalRange({
      tenant_id: tenantId,
      type: FiscalDocType.INVOICE,
      start_number: 1000,
      end_number: 999999,
      current_number: 1000,
      authorization_number: 'AUTH-TEST-001',
    }),
  );
}

export async function seedBankAccount(
  dataSource: DataSource,
  tenantId: string,
  opts?: { name?: string; bankName?: string; currency?: 'USD' | 'VES'; accountType?: string },
): Promise<BankAccount> {
  const bankAccount = Object.assign(new BankAccount(), {
    tenant_id: tenantId,
    name: opts?.name || 'Banesco de Papa',
    bank_name: opts?.bankName || 'Banesco',
    account_type: opts?.accountType || 'CORRIENTE',
    currency: opts?.currency || 'VES',
    current_balance: 0,
    is_active: true,
  });
  return dataSource.manager.save(BankAccount, bankAccount);
}

export async function seedActiveCashShift(
  dataSource: DataSource,
  tenantId: string,
  userId: string,
): Promise<CashShift> {
  return dataSource.manager.save(
    CashShift,
    new CashShift({
      tenant_id: tenantId,
      cashier_id: userId,
      status: CashShiftStatusEnum.OPEN,
      opening_balance_usd: 0,
      opening_balance_ves: 0,
      opened_at: new Date(),
    }),
  );
}
