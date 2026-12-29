import { DataSource } from 'typeorm';
import {
  createTestDataSource,
  resetAndMigrateTestDatabase,
  seedTenantAndOwner,
  seedClient,
  seedProductWithStock,
} from './test-db.helper';
import { AccountReceivableRepository } from '../../src/infrastructure/persistence/typeorm/repositories/account-receivable.repository';
import { SaleRepository } from '../../src/infrastructure/persistence/typeorm/repositories/sale.repository';
import { AccountReceivable, AccountStatus } from '../../src/domain/entities/account-receivable.entity';
import { Sale } from '../../src/domain/entities/sale.entity';
import { SaleItem } from '../../src/domain/entities/sale-item.entity';
import { SaleStatusEnum } from '../../src/domain/constants/domain.constants';

describe('PostgreSQL Integration: 04 - Strict Multi-Tenant Data Isolation', () => {
  let dataSource: DataSource;
  let tenantAId: string;
  let tenantBId: string;
  let saleAId: string;
  let cxcAId: string;
  let receivableRepo: AccountReceivableRepository;

  beforeAll(async () => {
    dataSource = await createTestDataSource();
    await resetAndMigrateTestDatabase(dataSource);

    const { tenant: tenantA, owner: ownerA } = await seedTenantAndOwner(dataSource, 'TENANTA');
    const { tenant: tenantB } = await seedTenantAndOwner(dataSource, 'TENANTB');
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    const clientA = await seedClient(dataSource, tenantAId, 'Cliente Exclusivo Tenant A');
    const productA = await seedProductWithStock(dataSource, tenantAId, ownerA.id, {
      name: 'Producto Secreto Tenant A',
      sku: 'SEC-A-001',
      priceUsd: 99,
    });

    const saleA = await dataSource.manager.save(
      Sale,
      new Sale({
        tenant_id: tenantAId,
        user_id: ownerA.id,
        client_id: clientA.id,
        invoice_number: 'FAC-A-0001',
        total_amount_usd: 99,
        exchange_rate_applied: 100,
        status: SaleStatusEnum.CREDIT,
        credit_days: 15,
      }),
    );
    saleAId = saleA.id;

    await dataSource.manager.save(
      SaleItem,
      new SaleItem({
        sale_id: saleA.id,
        product_id: productA.id,
        quantity: 1,
        price_at_time_usd: 99,
      }),
    );

    receivableRepo = new AccountReceivableRepository(dataSource.getRepository(AccountReceivable));
    const cxcA = await receivableRepo.save({
      tenant_id: tenantAId,
      client_id: clientA.id,
      client_name: clientA.name,
      reference_document_id: saleA.id,
      reference_document_number: saleA.invoice_number,
      previous_balance: 0,
      period_amount: 99,
      total_paid: 0,
      balance_due: 99,
      status: AccountStatus.PENDING,
    });
    cxcAId = cxcA.id;
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('prevents Tenant B from reading Tenant A CxC list, CxC detail items, or Sale details', async () => {
    // Tenant A sees its own CxC and sold items
    const listA = await receivableRepo.findAccountsByTenant(tenantAId);
    expect(listA).toHaveLength(1);
    const itemsA = await receivableRepo.findReceivableDetailItems(cxcAId, tenantAId);
    expect(itemsA?.items).toHaveLength(1);

    // Tenant B sees ZERO records from Tenant A
    const listB = await receivableRepo.findAccountsByTenant(tenantBId);
    expect(listB).toHaveLength(0);

    const itemsCrossTenant = await receivableRepo.findReceivableDetailItems(cxcAId, tenantBId);
    expect(itemsCrossTenant).toBeNull();

    // SaleRepository scoped to Tenant B cannot read Tenant A Sale
    const saleRepoB = new SaleRepository(dataSource.getRepository(Sale), {
      user: { tenant_id: tenantBId },
    });
    const crossSale = await saleRepoB.findSaleDetails(saleAId);
    expect(crossSale).toBeNull();
  });
});
