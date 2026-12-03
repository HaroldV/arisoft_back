import { CreatePurchaseReceptionUseCase } from '../create-purchase-reception.use-case';
import { BadRequestException } from '@nestjs/common';

describe('CreatePurchaseReceptionUseCase - Enforce Invoice Registration (TK-06)', () => {
  let useCase: CreatePurchaseReceptionUseCase;
  let mockOrderRepo: any;
  let mockReceptionRepo: any;
  let mockOrderItemRepo: any;
  let mockProductRepo: any;
  let mockStockMoveRepo: any;
  let mockCostHistoryRepo: any;
  let mockSerialRepo: any;
  let mockPayableRepo: any;
  let mockTenantRepo: any;
  let mockUserRepo: any;
  let mockWarehouseRepo: any;
  let mockDataSource: any;
  let mockQueryRunner: any;

  beforeEach(() => {
    mockOrderRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'order-123',
        tenant_id: 'tenant-123',
        supplier_name: 'Proveedor Central C.A.',
        supplier_rif: 'J-12345678-9',
        payment_term: 'CONTADO',
        currency: 'USD',
        items: [],
      }),
    };
    mockReceptionRepo = { save: jest.fn() };
    mockOrderItemRepo = { save: jest.fn() };
    mockProductRepo = { findOne: jest.fn(), save: jest.fn() };
    mockStockMoveRepo = { save: jest.fn() };
    mockCostHistoryRepo = { save: jest.fn() };
    mockSerialRepo = { save: jest.fn() };
    mockPayableRepo = { save: jest.fn() };
    mockTenantRepo = { findOne: jest.fn().mockResolvedValue({ id: 'tenant-123' }) };
    mockUserRepo = { findOne: jest.fn().mockResolvedValue({ id: 'user-123' }) };
    mockWarehouseRepo = { findOne: jest.fn().mockResolvedValue({ id: 'wh-123' }) };

    mockQueryRunner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      manager: {
        findOne: jest.fn().mockImplementation((entityClass) => {
          if (entityClass?.name === 'User' || entityClass === 'User') {
            return { id: 'user-123' };
          }
          if (entityClass?.name === 'Tenant' || entityClass === 'Tenant') {
            return { id: 'tenant-123' };
          }
          if (entityClass?.name === 'WarehouseLocation' || entityClass === 'WarehouseLocation') {
            return { id: 'wh-123' };
          }
          if (entityClass?.name === 'Product' || entityClass === 'Product') {
            return { id: 'p-1', tenant_id: 'tenant-123', name: 'Prod 1', current_stock: 5, cost_usd: 10 };
          }
          return mockOrderRepo.findOne();
        }),
        find: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation((entityClass, dto) => dto),
        save: jest.fn().mockImplementation((entityClassOrDto, maybeDto) => {
          const payload = maybeDto !== undefined ? maybeDto : entityClassOrDto;
          return Array.isArray(payload) ? payload : { id: 'rec-uuid-1', ...payload };
        }),
      },
    };

    mockDataSource = {
      createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
    };

    useCase = new CreatePurchaseReceptionUseCase(
      mockReceptionRepo,
      mockOrderRepo,
      mockOrderItemRepo,
      mockProductRepo,
      mockStockMoveRepo,
      mockCostHistoryRepo,
      mockSerialRepo,
      mockPayableRepo,
      mockTenantRepo,
      mockUserRepo,
      mockWarehouseRepo,
      mockDataSource,
    );
  });

  it('should reject reception if invoice number is not provided', async () => {
    await expect(
      useCase.execute('tenant-123', 'user-123', 'Operador', {
        orderId: 'order-123',
        supplierInvoiceNumber: '', // Empty invoice
        items: [{ productId: 'p-1', quantityReceived: 5, unitCostUsd: 10 }],
      })
    ).rejects.toThrow(BadRequestException);
  });

  it('should accept reception when a valid invoice number is supplied', async () => {
    const result = await useCase.execute('tenant-123', 'user-123', 'Operador', {
      orderId: 'order-123',
      supplierInvoiceNumber: 'FAC-PROV-7890',
      items: [{ productId: 'p-1', quantityReceived: 5, unitCostUsd: 10 }],
    });

    expect(result).toBeDefined();
    expect(result.supplier_invoice_number).toBe('FAC-PROV-7890');
    expect(mockQueryRunner.commitTransaction).toHaveBeenCalled();
  });
});
