import { DataSource } from 'typeorm';
import { BadRequestException } from '@nestjs/common';
import {
  createTestDataSource,
  resetAndMigrateTestDatabase,
  seedTenantAndOwner,
  seedClient,
  seedProductWithStock,
  seedInvoiceFiscalRange,
  seedBankAccount,
  seedActiveCashShift,
} from './test-db.helper';
import { CreateSaleUseCase } from '../../src/application/use-cases/pos/create-sale.use-case';
import { SaleRepository } from '../../src/infrastructure/persistence/typeorm/repositories/sale.repository';
import { ProductRepository } from '../../src/infrastructure/persistence/typeorm/repositories/product.repository';
import { StockMoveRepository } from '../../src/infrastructure/persistence/typeorm/repositories/stock-move.repository';
import { TenantRepository } from '../../src/infrastructure/persistence/typeorm/repositories/tenant.repository';
import { TenantFiscalRangeRepository } from '../../src/infrastructure/persistence/typeorm/repositories/tenant-fiscal-range.repository';
import { CashShiftRepository } from '../../src/infrastructure/persistence/typeorm/repositories/cash-shift.repository';
import { AccountReceivableRepository } from '../../src/infrastructure/persistence/typeorm/repositories/account-receivable.repository';
import { Sale } from '../../src/domain/entities/sale.entity';
import { SalePayment } from '../../src/domain/entities/sale-payment.entity';
import { Product } from '../../src/domain/entities/product.entity';
import { StockMove } from '../../src/domain/entities/stock-move.entity';
import { Tenant } from '../../src/domain/entities/tenant.entity';
import { TenantFiscalRange } from '../../src/domain/entities/tenant-fiscal-range.entity';
import { CashShift } from '../../src/domain/entities/cash-shift.entity';
import { AccountReceivable } from '../../src/domain/entities/account-receivable.entity';
import { AccountPayment, PaymentMethod } from '../../src/domain/entities/account-payment.entity';
import { BankAccount } from '../../src/domain/entities/bank-account.entity';
import { BankMovement } from '../../src/domain/entities/bank-movement.entity';
import { AccountStatusEnum, PaymentTermEnum, SaleStatusEnum } from '../../src/domain/constants/domain.constants';
import { UserRole } from '../../src/domain/entities/user.entity';

describe('PostgreSQL Integration: 02 - POS Credit Sale -> Automatic CxC -> Sold Items Detail', () => {
  let dataSource: DataSource;
  let tenantId: string;
  let ownerId: string;
  let clientId: string;
  let productId: string;
  let bankAccountId: string;
  let createSaleUseCase: CreateSaleUseCase;
  let receivableRepo: AccountReceivableRepository;
  let saleRepo: SaleRepository;

  beforeAll(async () => {
    dataSource = await createTestDataSource();
    await resetAndMigrateTestDatabase(dataSource);

    const { tenant, owner } = await seedTenantAndOwner(dataSource, 'POS');
    tenantId = tenant.id;
    ownerId = owner.id;

    const client = await seedClient(dataSource, tenantId, 'Distribuidora Real C.A.');
    clientId = client.id;

    const product = await seedProductWithStock(dataSource, tenantId, ownerId, {
      name: 'Aceite Sintético 5W30',
      sku: 'ACE-5W30',
      priceUsd: 20,
      costUsd: 12,
      initialStock: 100,
    });
    productId = product.id;

    await seedInvoiceFiscalRange(dataSource, tenantId);
    const bankAccount = await seedBankAccount(dataSource, tenantId, {
      name: 'Banesco de Papa',
      bankName: 'Banesco',
      currency: 'VES',
      accountType: 'CORRIENTE',
    });
    bankAccountId = bankAccount.id;
    await seedActiveCashShift(dataSource, tenantId, ownerId);

    const fakeRequest = { user: { tenant_id: tenantId } };
    saleRepo = new SaleRepository(dataSource.getRepository(Sale), fakeRequest);
    const productRepo = new ProductRepository(dataSource.getRepository(Product), fakeRequest);
    const stockMoveRepo = new StockMoveRepository(dataSource.getRepository(StockMove), fakeRequest);
    const tenantRepo = new TenantRepository(dataSource.getRepository(Tenant));
    const fiscalRangeRepo = new TenantFiscalRangeRepository(dataSource.getRepository(TenantFiscalRange), fakeRequest);
    const cashShiftRepo = new CashShiftRepository(dataSource.getRepository(CashShift), fakeRequest);
    receivableRepo = new AccountReceivableRepository(dataSource.getRepository(AccountReceivable));

    createSaleUseCase = new CreateSaleUseCase(
      saleRepo,
      productRepo,
      stockMoveRepo,
      tenantRepo,
      fiscalRangeRepo,
      cashShiftRepo,
      dataSource,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('persists a 100% credit sale, creates PENDING CxC with due_date, and resolves sold items from real Postgres', async () => {
    const res = await createSaleUseCase.execute(
      tenantId,
      { id: ownerId, role: UserRole.OWNER, permissions: [] },
      {
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_15,
        creditDays: 15,
        exchangeRateApplied: 100,
        applyTax: false,
        payments: [],
        items: [{ productId, quantity: 3 }],
      },
    );

    expect(res.isCreditSale).toBe(true);
    expect(res.creditDays).toBe(15);
    expect(res.accountReceivableId).toBeTruthy();

    // Verify Sale persisted in Postgres
    const sale = await dataSource.manager.findOneByOrFail(Sale, { id: res.saleId });
    expect(sale.status).toBe(SaleStatusEnum.CREDIT);
    expect(sale.credit_days).toBe(15);
    expect(sale.payment_term).toBe('CREDITO_15');
    expect(sale.due_date).toBeTruthy();

    // Verify NO fake cash SalePayment was created
    const salePayments = await dataSource.manager.find(SalePayment, { where: { sale_id: sale.id } });
    expect(salePayments).toHaveLength(0);

    // Verify AccountReceivable persisted in Postgres
    const cxc = await dataSource.manager.findOneByOrFail(AccountReceivable, { id: res.accountReceivableId! });
    expect(cxc.tenant_id).toBe(tenantId);
    expect(cxc.client_id).toBe(clientId);
    expect(cxc.reference_document_id).toBe(sale.id);
    expect(cxc.reference_document_number).toBe(sale.invoice_number);
    expect(Number(cxc.period_amount)).toBe(60);
    expect(Number(cxc.total_paid)).toBe(0);
    expect(Number(cxc.balance_due)).toBe(60);
    expect(cxc.status).toBe(AccountStatusEnum.PENDING);
    expect(cxc.credit_days).toBe(15);

    // Verify CxC "eye icon" endpoint repository resolves sold items from real Postgres
    const detail = await receivableRepo.findReceivableDetailItems(cxc.id, tenantId);
    expect(detail).not.toBeNull();
    expect(detail!.source_type).toBe('SALE');
    expect(detail!.items).toHaveLength(1);
    expect(detail!.items[0].product_name).toBe('Aceite Sintético 5W30');
    expect(detail!.items[0].sku).toBe('ACE-5W30');
    expect(detail!.items[0].quantity).toBe(3);
    expect(detail!.items[0].unit_price_usd).toBe(20);
    expect(detail!.items[0].net_total).toBe(60);

    // Verify Sales History normalizes due_date to YYYY-MM-DD (no timestamp)
    const history = await saleRepo.findSalesWithCashier();
    const matchedHistory = history.find((h) => h.id === sale.id);
    expect(matchedHistory).toBeDefined();
    expect(matchedHistory.status).toBe(SaleStatusEnum.CREDIT);
    expect(matchedHistory.due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('persists a credit sale with partial VES bank down payment passing account_payments NOT NULL and CHECK constraints', async () => {
    const res = await createSaleUseCase.execute(
      tenantId,
      { id: ownerId, role: UserRole.OWNER, permissions: [] },
      {
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_30,
        creditDays: 30,
        exchangeRateApplied: 100,
        applyTax: false,
        payments: [
          {
            paymentMethod: 'Banesco de Papa (Banesco)',
            bankAccountId,
            amountOriginal: 1000, // 1000 VES / 100 = $10 USD on a $40 USD sale
            currency: 'VES',
            lastFourDigits: '4512',
          },
        ],
        items: [{ productId, quantity: 2 }],
      },
    );

    expect(res.accountReceivableId).toBeTruthy();

    // Verify AccountReceivable is PARTIAL with $10 paid and $30 balance_due
    const cxc = await dataSource.manager.findOneByOrFail(AccountReceivable, { id: res.accountReceivableId! });
    expect(cxc.status).toBe(AccountStatusEnum.PARTIAL);
    expect(Number(cxc.period_amount)).toBe(40);
    expect(Number(cxc.total_paid)).toBe(10);
    expect(Number(cxc.balance_due)).toBe(30);

    // Verify AccountPayment satisfied Postgres NOT NULL account_id & CHECK constraint payment_method
    const accPayments = await dataSource.manager.find(AccountPayment, { where: { account_id: cxc.id } });
    expect(accPayments).toHaveLength(1);
    expect(accPayments[0].account_id).toBe(cxc.id);
    expect(accPayments[0].payment_method).toBe(PaymentMethod.DEBIT_BS);
    expect(Number(accPayments[0].amount_usd)).toBe(10);

    // Verify BankAccount balance & BankMovement updated atomically
    const updatedBank = await dataSource.manager.findOneByOrFail(BankAccount, { id: bankAccountId });
    expect(Number(updatedBank.current_balance)).toBe(1000);
    const movements = await dataSource.manager.find(BankMovement, { where: { account_id: bankAccountId } });
    expect(movements.length).toBeGreaterThanOrEqual(1);
  });

  it('rejects a credit sale when down payment covers 100% and rolls back atomically in Postgres', async () => {
    const salesCountBefore = await dataSource.manager.count(Sale, { where: { tenant_id: tenantId } });
    const cxcCountBefore = await dataSource.manager.count(AccountReceivable, { where: { tenant_id: tenantId } });

    await expect(
      createSaleUseCase.execute(
        tenantId,
        { id: ownerId, role: UserRole.OWNER, permissions: [] },
        {
          clientId,
          paymentTerm: PaymentTermEnum.CREDITO_15,
          creditDays: 15,
          exchangeRateApplied: 100,
          applyTax: false,
          payments: [
            {
              paymentMethod: 'CASH_USD',
              amountOriginal: 20,
              currency: 'USD',
            },
          ],
          items: [{ productId, quantity: 1 }],
        },
      ),
    ).rejects.toThrow(BadRequestException);

    // Confirm atomic rollback: no orphan Sale or AccountReceivable
    const salesCountAfter = await dataSource.manager.count(Sale, { where: { tenant_id: tenantId } });
    const cxcCountAfter = await dataSource.manager.count(AccountReceivable, { where: { tenant_id: tenantId } });
    expect(salesCountAfter).toBe(salesCountBefore);
    expect(cxcCountAfter).toBe(cxcCountBefore);
  });
});
