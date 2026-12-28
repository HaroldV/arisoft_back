import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CreateSaleUseCase } from '../create-sale.use-case';
import { Sale } from '../../../../domain/entities/sale.entity';
import { SalePayment } from '../../../../domain/entities/sale-payment.entity';
import { Client } from '../../../../domain/entities/client.entity';
import { AccountReceivable } from '../../../../domain/entities/account-receivable.entity';
import { AccountPayment } from '../../../../domain/entities/account-payment.entity';
import { AccountStatusEnum, PaymentTermEnum, SaleStatusEnum } from '../../../../domain/constants/domain.constants';

describe('CreateSaleUseCase - Credit Days & Automatic CxC Flow', () => {
  const tenantId = '69430cba-f5b2-4cf2-b7e3-721394c1765c';
  const userId = '11111111-1111-1111-1111-111111111111';
  const clientId = '22222222-2222-2222-2222-222222222222';
  const productId = '33333333-3333-3333-3333-333333333333';

  let savedEntities: Array<{ entity: any; data: any }>;
  let mockManager: any;
  let useCase: CreateSaleUseCase;

  beforeEach(() => {
    savedEntities = [];

    mockManager = {
      count: jest.fn().mockResolvedValue(4),
      findOne: jest.fn().mockImplementation((entity, opts) => {
        if (entity === Client && opts?.where?.id === clientId) {
          return Promise.resolve({
            id: clientId,
            tenant_id: tenantId,
            name: 'Inversiones El Sol C.A.',
            tax_id: 'J-12345678-9',
          });
        }
        return Promise.resolve(null);
      }),
      save: jest.fn().mockImplementation((entity, data) => {
        const record = { ...data };
        if (entity === Sale && !record.id) record.id = 'sale-uuid-1';
        if (entity === AccountReceivable && !record.id) record.id = 'cxc-uuid-1';
        if (entity === SalePayment && !record.id) record.id = 'sp-uuid-1';
        savedEntities.push({ entity, data: record });
        return Promise.resolve(record);
      }),
      delete: jest.fn().mockResolvedValue({}),
    };

    const mockDataSource = {
      transaction: jest.fn().mockImplementation((cb) => cb(mockManager)),
      getRepository: jest.fn(),
    };

    useCase = new CreateSaleUseCase(
      {} as any,
      {
        findByIds: jest.fn().mockResolvedValue([
          {
            id: productId,
            name: 'Caja de Aceite',
            sku: 'ACE-100',
            price_usd: 50,
            cost_usd: 30,
            tax_rate: 16,
            product_type: 'SIMPLE',
          },
        ]),
      } as any,
      {
        getCurrentStocks: jest.fn().mockResolvedValue(new Map([[productId, 20]])),
      } as any,
      {
        findById: jest.fn().mockResolvedValue({ id: tenantId, settings: { allow_negative_stock: false } }),
      } as any,
      {
        getNextRangeNumbers: jest.fn().mockResolvedValue({
          documentNumber: 'FAC-000010',
          controlNumber: 'CTRL-000010',
        }),
      } as any,
      {
        findActiveShift: jest.fn().mockResolvedValue({
          id: 'shift-1',
          branch_id: 'branch-1',
          branch: { default_warehouse_id: 'wh-1' },
        }),
      } as any,
      mockDataSource as any,
    );
  });

  it('should register a 100% credit sale with 15 credit days and automatically create a PENDING AccountReceivable without fake cash payment', async () => {
    const result = await useCase.execute(
      tenantId,
      { id: userId, role: 'OWNER', permissions: [] },
      {
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_15,
        creditDays: 15,
        exchangeRateApplied: 40,
        applyTax: false,
        payments: [],
        items: [{ productId, quantity: 2 }],
      },
    );

    expect(result.isCreditSale).toBe(true);
    expect(result.creditDays).toBe(15);
    expect(result.paymentTerm).toBe('CREDITO_15');
    expect(result.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.accountReceivableId).toBe('cxc-uuid-1');

    const savedSale = savedEntities.find((e) => e.entity === Sale)?.data;
    expect(savedSale.status).toBe(SaleStatusEnum.CREDIT);
    expect(savedSale.credit_days).toBe(15);
    expect(savedSale.payment_term).toBe('CREDITO_15');
    expect(savedSale.due_date).toBe(result.dueDate);

    // Must NOT create a fake CASH_USD payment when payments is empty on credit sale
    const savedPayments = savedEntities.filter((e) => e.entity === SalePayment);
    expect(savedPayments).toHaveLength(0);

    // Must automatically create AccountReceivable linked to Sale
    const savedCxc = savedEntities.find((e) => e.entity === AccountReceivable)?.data;
    expect(savedCxc).toBeDefined();
    expect(savedCxc.tenant_id).toBe(tenantId);
    expect(savedCxc.client_id).toBe(clientId);
    expect(savedCxc.client_name).toBe('Inversiones El Sol C.A.');
    expect(savedCxc.reference_document_id).toBe('sale-uuid-1');
    expect(savedCxc.reference_document_number).toBe('FAC-000010');
    expect(savedCxc.period_amount).toBe(100);
    expect(savedCxc.total_paid).toBe(0);
    expect(savedCxc.balance_due).toBe(100);
    expect(savedCxc.credit_days).toBe(15);
    expect(savedCxc.due_date).toBe(result.dueDate);
    expect(savedCxc.status).toBe(AccountStatusEnum.PENDING);
  });

  it('should register a credit sale with a partial initial down payment and create a PARTIAL AccountReceivable with initial payment trace', async () => {
    const result = await useCase.execute(
      tenantId,
      { id: userId, role: 'OWNER', permissions: [] },
      {
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_CUSTOM,
        creditDays: 45,
        exchangeRateApplied: 40,
        applyTax: false,
        payments: [
          {
            paymentMethod: 'CASH_USD',
            amountOriginal: 30,
            currency: 'USD',
          },
        ],
        items: [{ productId, quantity: 2 }],
      },
    );

    expect(result.creditDays).toBe(45);
    expect(result.paymentTerm).toBe('CREDITO_45');

    const savedPayments = savedEntities.filter((e) => e.entity === SalePayment);
    expect(savedPayments).toHaveLength(1);
    expect(savedPayments[0].data.amount_usd).toBe(30);

    const savedCxc = savedEntities.find((e) => e.entity === AccountReceivable)?.data;
    expect(savedCxc).toBeDefined();
    expect(savedCxc.period_amount).toBe(100);
    expect(savedCxc.total_paid).toBe(30);
    expect(savedCxc.balance_due).toBe(70);
    expect(savedCxc.status).toBe(AccountStatusEnum.PARTIAL);

    const savedAccPayments = savedEntities.filter((e) => e.entity === AccountPayment);
    expect(savedAccPayments).toHaveLength(1);
    expect(savedAccPayments[0].data.account_id).toBe('cxc-uuid-1');
    expect(savedAccPayments[0].data.payment_method).toBe('CASH_USD');
    expect(savedAccPayments[0].data.amount_usd).toBe(30);
  });

  it('should map bank account display names (e.g. Banesco VES) to valid AccountPayment PaymentMethod enum for Postgres check constraint', async () => {
    await useCase.execute(
      tenantId,
      { id: userId, role: 'OWNER', permissions: [] },
      {
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_15,
        creditDays: 15,
        exchangeRateApplied: 1000,
        applyTax: false,
        payments: [
          {
            paymentMethod: 'Banesco de Papa (Banesco)',
            amountOriginal: 1000,
            currency: 'VES',
            lastFourDigits: '4321',
          },
        ],
        items: [{ productId, quantity: 2 }],
      },
    );

    const savedAccPayments = savedEntities.filter((e) => e.entity === AccountPayment);
    expect(savedAccPayments).toHaveLength(1);
    expect(savedAccPayments[0].data.payment_method).toBe('DEBIT_BS');
    expect(savedAccPayments[0].data.amount_usd).toBe(1);
  });

  it('should reject a credit sale when no clientId is provided', async () => {
    await expect(
      useCase.execute(
        tenantId,
        { id: userId, role: 'OWNER', permissions: [] },
        {
          paymentTerm: PaymentTermEnum.CREDITO_30,
          creditDays: 30,
          exchangeRateApplied: 40,
          items: [{ productId, quantity: 1 }],
        },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('should reject a credit sale when clientId does not exist for tenant', async () => {
    await expect(
      useCase.execute(
        tenantId,
        { id: userId, role: 'OWNER', permissions: [] },
        {
          clientId: '99999999-9999-9999-9999-999999999999',
          paymentTerm: PaymentTermEnum.CREDITO_30,
          creditDays: 30,
          exchangeRateApplied: 40,
          items: [{ productId, quantity: 1 }],
        },
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('should reject a credit sale when initial payment covers or exceeds the total amount', async () => {
    await expect(
      useCase.execute(
        tenantId,
        { id: userId, role: 'OWNER', permissions: [] },
        {
          clientId,
          paymentTerm: PaymentTermEnum.CREDITO_15,
          creditDays: 15,
          exchangeRateApplied: 40,
          applyTax: false,
          payments: [
            {
              paymentMethod: 'CASH_USD',
              amountOriginal: 100,
              currency: 'USD',
            },
          ],
          items: [{ productId, quantity: 2 }],
        },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('should NOT create an AccountReceivable for standard CONTADO sales', async () => {
    const result = await useCase.execute(
      tenantId,
      { id: userId, role: 'OWNER', permissions: [] },
      {
        clientId,
        paymentTerm: PaymentTermEnum.CONTADO,
        exchangeRateApplied: 40,
        payments: [{ paymentMethod: 'CASH_USD', amountOriginal: 50, currency: 'USD' }],
        items: [{ productId, quantity: 1 }],
      },
    );

    expect(result.isCreditSale).toBe(false);
    expect(result.creditDays).toBe(0);
    expect(result.accountReceivableId).toBeNull();

    const savedCxc = savedEntities.find((e) => e.entity === AccountReceivable);
    expect(savedCxc).toBeUndefined();
  });
});
