import { RegisterPurchaseUseCase } from '../register-purchase.use-case';
import { AccountPayable } from '../../../../domain/entities/account-payable.entity';
import { AccountStatusEnum } from '../../../../domain/constants/domain.constants';

describe('RegisterPurchaseUseCase - Credit to CxP integration (TK-02)', () => {
  let useCase: RegisterPurchaseUseCase;
  let mockInvoiceRepo: any;
  let mockProductRepo: any;
  let mockDataSource: any;
  let mockManager: any;
  let savedEntities: any[];

  beforeEach(() => {
    savedEntities = [];
    mockInvoiceRepo = {
      findByInvoiceNumber: jest.fn().mockResolvedValue(null),
    };
    mockProductRepo = {
      findByIds: jest.fn().mockResolvedValue([{ id: 'prod-1', sku: 'P1', current_stock: 10, cost_usd: 5 }]),
    };
    mockManager = {
      findOne: jest.fn().mockImplementation((entityClass, options) => {
        if (options?.where?.id === 'prod-1') {
          return { id: 'prod-1', sku: 'P1', current_stock: 10, cost_usd: 5 };
        }
        return null;
      }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn().mockImplementation((entityClass, entity) => {
        savedEntities.push({ entityClass, entity });
        return { id: 'generated-id-123', ...entity };
      }),
    };

    mockDataSource = {
      transaction: jest.fn().mockImplementation(async (cb) => {
        return cb(mockManager);
      }),
    };

    useCase = new RegisterPurchaseUseCase(mockInvoiceRepo, mockProductRepo, mockDataSource);
  });

  it('should automatically register an AccountPayable (CxP) when paymentTerm is CREDIT', async () => {
    const tenantId = '11111111-1111-1111-1111-111111111111';
    const userId = '22222222-2222-2222-2222-222222222222';

    const dto: any = {
      invoiceNumber: 'FAC-CRED-999',
      supplierName: 'Distribuidora Los Andes C.A.',
      providerId: '33333333-3333-3333-3333-333333333333',
      paymentTerm: 'CREDITO_30',
      currency: 'USD',
      issueDate: '2026-11-25',
      items: [
        {
          productId: 'prod-1',
          quantity: 10,
          unitCostUsd: 25.5,
        },
      ],
    };

    const result = await useCase.execute(tenantId, userId, dto);
    expect(result).toBeDefined();

    // Verify AccountPayable was saved
    const payableRecord = savedEntities.find((e) => e.entityClass === AccountPayable || e.entity instanceof AccountPayable);
    expect(payableRecord).toBeDefined();
    expect(payableRecord.entity.provider_name).toBe('Distribuidora Los Andes C.A.');
    expect(payableRecord.entity.provider_id).toBe('33333333-3333-3333-3333-333333333333');
    expect(payableRecord.entity.period_amount).toBe(255);
    expect(payableRecord.entity.balance_due).toBe(255);
    expect(payableRecord.entity.status).toBe(AccountStatusEnum.PENDING);
    expect(payableRecord.entity.reference_document_number).toBe('FAC-CRED-999');
    expect(payableRecord.entity.notes).toContain('30 días');
  });

  it('should handle custom payment terms days (e.g. 45 days) and reflect in notes/metadata', async () => {
    const tenantId = '11111111-1111-1111-1111-111111111111';
    const userId = '22222222-2222-2222-2222-222222222222';

    const dto: any = {
      invoiceNumber: 'FAC-CUSTOM-45',
      supplierName: 'Importadora Central S.A.',
      paymentTerm: 'CREDITO_CUSTOM',
      paymentTermsDays: 45,
      currency: 'USD',
      items: [
        {
          productId: 'prod-1',
          quantity: 2,
          unitCostUsd: 50,
        },
      ],
    };

    await useCase.execute(tenantId, userId, dto);

    const payableRecord = savedEntities.find((e) => e.entityClass === AccountPayable || e.entity instanceof AccountPayable);
    expect(payableRecord).toBeDefined();
    expect(payableRecord.entity.notes).toContain('45 días');
    expect(payableRecord.entity.balance_due).toBe(100);
  });
});
