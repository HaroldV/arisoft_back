import { BulkUploadProductsUseCase } from '../bulk-upload-products.use-case';
import { ForbiddenException } from '@nestjs/common';
import { Tenant } from '../../../../domain/entities/tenant.entity';

describe('BulkUploadProductsUseCase - Single-use restriction and Admin Unlock (TK-04)', () => {
  let useCase: BulkUploadProductsUseCase;
  let mockProductRepo: any;
  let mockStockMoveRepo: any;
  let mockDataSource: any;
  let mockTenantRepo: any;
  let mockManager: any;

  const tenantId = 'tenant-test-uuid';

  beforeEach(() => {
    mockProductRepo = {
      findBySkus: jest.fn().mockResolvedValue([]),
      save: jest.fn(),
    };
    mockStockMoveRepo = {
      save: jest.fn(),
    };

    const mockQueryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue({ id: 'cat-id-uuid', name: 'General' }),
    };

    mockManager = {
      save: jest.fn().mockImplementation(async (entityClass, data) => ({ ...data, id: 'uuid-saved' })),
      findOne: jest.fn().mockResolvedValue({ id: 'cat-id-uuid', name: 'General' }),
      createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder),
    };

    mockTenantRepo = {
      findOne: jest.fn(),
      save: jest.fn().mockImplementation((t) => Promise.resolve(t)),
    };

    mockDataSource = {
      getRepository: jest.fn().mockImplementation((entityClass) => {
        if (entityClass === Tenant) return mockTenantRepo;
        return null;
      }),
      transaction: jest.fn().mockImplementation(async (cb) => cb(mockManager)),
    };

    useCase = new BulkUploadProductsUseCase(mockProductRepo, mockStockMoveRepo, mockDataSource);
  });

  it('should allow first bulk upload and mark bulk_upload_completed in tenant settings', async () => {
    const tenant = new Tenant({
      id: tenantId,
      company_name: 'Empresa Test',
      settings: {},
    });
    mockTenantRepo.findOne.mockResolvedValue(tenant);

    const products = [
      {
        sku: 'SKU-001',
        name: 'Producto Uno',
        costUsd: 10,
        priceUsd: 15,
        taxRate: 16,
        initialStock: 10,
      },
    ];

    const result = await useCase.execute(tenantId, products as any);
    if (result.errors.length > 0) {
      console.log('Errors:', result.errors);
    }
    expect(result.success).toHaveLength(1);
    expect(mockTenantRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          bulk_upload_completed: true,
          bulk_upload_allowed: false,
        }),
      })
    );
  });

  it('should block subsequent bulk upload when bulk_upload_completed is true and bulk_upload_allowed is not set', async () => {
    const tenant = new Tenant({
      id: tenantId,
      company_name: 'Empresa Test',
      settings: {
        bulk_upload_completed: true,
      },
    });
    mockTenantRepo.findOne.mockResolvedValue(tenant);

    const products = [
      {
        sku: 'SKU-002',
        name: 'Producto Dos',
        costUsd: 10,
        priceUsd: 15,
        taxRate: 16,
        initialStock: 10,
      },
    ];

    await expect(useCase.execute(tenantId, products as any)).rejects.toThrow(ForbiddenException);
  });

  it('should permit bulk upload when admin enables bulk_upload_allowed: true', async () => {
    const tenant = new Tenant({
      id: tenantId,
      company_name: 'Empresa Test',
      settings: {
        bulk_upload_completed: true,
        bulk_upload_allowed: true, // Unlocked by admin
      },
    });
    mockTenantRepo.findOne.mockResolvedValue(tenant);

    const products = [
      {
        sku: 'SKU-003',
        name: 'Producto Tres',
        costUsd: 10,
        priceUsd: 15,
        taxRate: 16,
        initialStock: 10,
      },
    ];

    const result = await useCase.execute(tenantId, products as any);
    expect(result.success).toHaveLength(1);
    // After execution, it relocks bulk_upload_allowed
    expect(mockTenantRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          bulk_upload_completed: true,
          bulk_upload_allowed: false,
        }),
      })
    );
  });
});
