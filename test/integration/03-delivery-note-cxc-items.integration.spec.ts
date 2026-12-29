import { DataSource } from 'typeorm';
import {
  createTestDataSource,
  resetAndMigrateTestDatabase,
  seedTenantAndOwner,
  seedClient,
  seedProductWithStock,
} from './test-db.helper';
import { CreateCommercialDocumentUseCase } from '../../src/application/use-cases/sales/create-commercial-document.use-case';
import { CommercialDocumentRepository } from '../../src/infrastructure/persistence/typeorm/repositories/commercial-document.repository';
import { StockMoveRepository } from '../../src/infrastructure/persistence/typeorm/repositories/stock-move.repository';
import { ProductRepository } from '../../src/infrastructure/persistence/typeorm/repositories/product.repository';
import { AccountReceivableRepository } from '../../src/infrastructure/persistence/typeorm/repositories/account-receivable.repository';
import { CommercialDocument, CommercialDocumentType } from '../../src/domain/entities/commercial-document.entity';
import { StockMove } from '../../src/domain/entities/stock-move.entity';
import { Product } from '../../src/domain/entities/product.entity';
import { AccountReceivable, AccountStatus } from '../../src/domain/entities/account-receivable.entity';

describe('PostgreSQL Integration: 03 - Delivery Note -> CxC -> Items Detail (Direct & Legacy Notes Fallback)', () => {
  let dataSource: DataSource;
  let tenantId: string;
  let ownerId: string;
  let clientId: string;
  let productId: string;
  let createDocUseCase: CreateCommercialDocumentUseCase;
  let receivableRepo: AccountReceivableRepository;

  beforeAll(async () => {
    dataSource = await createTestDataSource();
    await resetAndMigrateTestDatabase(dataSource);

    const { tenant, owner } = await seedTenantAndOwner(dataSource, 'DELIV');
    tenantId = tenant.id;
    ownerId = owner.id;

    const client = await seedClient(dataSource, tenantId, 'Comercial Zulia C.A.');
    clientId = client.id;

    const product = await seedProductWithStock(dataSource, tenantId, ownerId, {
      name: 'Coca-Cola Sabor Original 2L',
      sku: 'COCA-2L',
      priceUsd: 2.5,
      costUsd: 1.5,
      initialStock: 200,
    });
    productId = product.id;

    const fakeRequest = { user: { tenant_id: tenantId } };
    const docRepo = new CommercialDocumentRepository(dataSource.getRepository(CommercialDocument));
    const stockMoveRepo = new StockMoveRepository(dataSource.getRepository(StockMove), fakeRequest);
    const productRepo = new ProductRepository(dataSource.getRepository(Product), fakeRequest);
    receivableRepo = new AccountReceivableRepository(dataSource.getRepository(AccountReceivable));

    createDocUseCase = new CreateCommercialDocumentUseCase(
      docRepo,
      stockMoveRepo,
      productRepo,
      receivableRepo,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('creates a Delivery Note, auto-registers CxC, and resolves items both via reference_document_id and legacy notes fallback', async () => {
    const doc = await createDocUseCase.execute(
      tenantId,
      {
        document_type: CommercialDocumentType.DELIVERY_NOTE,
        client_id: clientId,
        client_name: 'Comercial Zulia C.A.',
        issue_date: '2026-12-29',
        exchange_rate: 100,
        items: [
          {
            product_id: productId,
            product_name: 'Coca-Cola Sabor Original 2L',
            sku: 'COCA-2L',
            unit_price_usd: 2.5,
            quantity: 4,
            tax_rate: 16,
          },
        ],
      },
      { id: ownerId, name: 'Owner DELIV' },
    );

    expect(doc.id).toBeTruthy();
    expect(doc.document_number).toMatch(/^NDE-/);

    // 1. Direct linkage via reference_document_id
    const autoCxc = await dataSource.manager.findOneByOrFail(AccountReceivable, {
      tenant_id: tenantId,
      reference_document_id: doc.id,
    });

    const directDetail = await receivableRepo.findReceivableDetailItems(autoCxc.id, tenantId);
    expect(directDetail?.source_type).toBe('COMMERCIAL_DOCUMENT');
    expect(directDetail?.items).toHaveLength(1);
    expect(directDetail?.items[0].product_name).toBe('Coca-Cola Sabor Original 2L');
    expect(directDetail?.items[0].quantity).toBe(4);

    // 2. Legacy notes-only CxC (reference_document_id = NULL, reference_document_number = NULL)
    const legacyCxc = await receivableRepo.save({
      tenant_id: tenantId,
      client_name: 'Comercial Zulia C.A.',
      reference_date: '2026-12-29',
      notes: `Factura Fiscal FACT-2026-9999 emitida por Nota de Entrega #${doc.document_number}. Crédito a 7 días.`,
      previous_balance: 0,
      period_amount: 11.6,
      total_paid: 0,
      balance_due: 11.6,
      status: AccountStatus.PENDING,
    });

    const fallbackDetail = await receivableRepo.findReceivableDetailItems(legacyCxc.id, tenantId);
    expect(fallbackDetail?.source_type).toBe('COMMERCIAL_DOCUMENT');
    expect(fallbackDetail?.reference_document_number).toBe(doc.document_number);
    expect(fallbackDetail?.items).toHaveLength(1);
    expect(fallbackDetail?.items[0].product_name).toBe('Coca-Cola Sabor Original 2L');
  });
});
