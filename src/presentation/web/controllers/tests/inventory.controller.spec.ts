import { InventoryController } from '../inventory.controller';
import { BulkUploadProductsUseCase } from '../../../../application/use-cases/inventory/bulk-upload-products.use-case';
import { RegisterPurchaseUseCase } from '../../../../application/use-cases/inventory/register-purchase.use-case';
import { UpdateProductUseCase } from '../../../../application/use-cases/inventory/update-product.use-case';
import { DeleteProductUseCase } from '../../../../application/use-cases/inventory/delete-product.use-case';
import { ProductRepository } from '../../../../infrastructure/persistence/typeorm/repositories/product.repository';
import { PurchaseInvoiceRepository } from '../../../../infrastructure/persistence/typeorm/repositories/purchase-invoice.repository';
import { NotFoundException } from '@nestjs/common';
import { ANY_MODULES_KEY, AppModule } from '../../../../infrastructure/auth/decorators/modules.decorator';

describe('InventoryController', () => {
  let controller: InventoryController;
  let useCase: BulkUploadProductsUseCase;
  let registerPurchaseUseCase: RegisterPurchaseUseCase;
  let updateUseCase: UpdateProductUseCase;
  let deleteUseCase: DeleteProductUseCase;
  let assembleBundleUseCase: any;
  let productRepo: jest.Mocked<ProductRepository>;
  let purchaseInvoiceRepo: jest.Mocked<PurchaseInvoiceRepository>;

  beforeEach(() => {
    useCase = { execute: jest.fn() } as any;
    registerPurchaseUseCase = { execute: jest.fn() } as any;
    const registerPurchaseNoteUseCase = { execute: jest.fn() } as any;
    updateUseCase = { execute: jest.fn() } as any;
    deleteUseCase = { execute: jest.fn() } as any;
    productRepo = {
      findProductsWithStock: jest.fn(),
    } as any;
    purchaseInvoiceRepo = {
      findPurchasesWithCreator: jest.fn(),
      findPurchaseDetails: jest.fn(),
    } as any;
    const purchaseFiscalNoteRepo = {
      findNotesList: jest.fn(),
      findNoteDetails: jest.fn(),
    } as any;
    const createStockAdjustmentUseCase = {
      execute: jest.fn(),
      executeTransfer: jest.fn(),
    } as any;
    const stockMoveRepo = {
      findAllFiltered: jest.fn(),
      save: jest.fn(),
      getCurrentStock: jest.fn(),
    } as any;
    const snapshotService = {
      generateDailySnapshot: jest.fn(),
      getValuationReport: jest.fn(),
    } as any;
    const setProductComponentsUseCase = {
      execute: jest.fn(),
    } as any;
    const disassembleBundleUseCase = {
      execute: jest.fn(),
    } as any;
    assembleBundleUseCase = {
      execute: jest.fn(),
    };
    const getParentBundlesUseCase = {
      execute: jest.fn(),
    } as any;
    const productComponentRepo = {
      findByParentId: jest.fn(),
      findParentBundlesForChild: jest.fn(),
    } as any;

    controller = new InventoryController(
      useCase,
      registerPurchaseUseCase,
      registerPurchaseNoteUseCase,
      updateUseCase,
      deleteUseCase,
      createStockAdjustmentUseCase,
      setProductComponentsUseCase,
      disassembleBundleUseCase,
      assembleBundleUseCase,
      getParentBundlesUseCase,
      productComponentRepo,
      productRepo,
      purchaseInvoiceRepo,
      purchaseFiscalNoteRepo,
      stockMoveRepo,
      snapshotService,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should allow INVENTORY, POS and SALES modules on GET /inventory/products', () => {
    const modules = Reflect.getMetadata(ANY_MODULES_KEY, InventoryController.prototype.getProducts);
    expect(modules).toEqual(expect.arrayContaining([AppModule.INVENTORY, AppModule.POS, AppModule.SALES]));
  });

  it('should call findProductsWithStock when getting products', async () => {
    const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const mockRequest = {
      user: {
        tenant_id: tenantId,
      },
    };

    productRepo.findProductsWithStock.mockResolvedValue([]);

    await controller.getProducts(tenantId, mockRequest as any, 'SKU-123', 'product-name');

    expect(productRepo.findProductsWithStock).toHaveBeenCalledWith({
      sku: 'SKU-123',
      name: 'product-name',
    });
  });

  it('should call findPurchasesWithCreator when getting purchases', async () => {
    const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const mockRequest = {
      user: {
        tenant_id: tenantId,
      },
    };

    purchaseInvoiceRepo.findPurchasesWithCreator.mockResolvedValue([]);

    await controller.getPurchases(tenantId, mockRequest as any);

    expect(purchaseInvoiceRepo.findPurchasesWithCreator).toHaveBeenCalled();
  });

  it('should call findPurchaseDetails when getting purchase details', async () => {
    const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const mockRequest = {
      user: {
        tenant_id: tenantId,
      },
    };
    const validUuid = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';

    purchaseInvoiceRepo.findPurchaseDetails.mockResolvedValue({ id: validUuid } as any);

    const result = await controller.getPurchaseDetails(validUuid, tenantId, mockRequest as any);

    expect(purchaseInvoiceRepo.findPurchaseDetails).toHaveBeenCalledWith(validUuid);
    expect(result).toEqual({ id: validUuid });
  });

  it('should throw NotFoundException when purchase details do not exist', async () => {
    const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const mockRequest = {
      user: {
        tenant_id: tenantId,
      },
    };
    const validUuid = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';

    purchaseInvoiceRepo.findPurchaseDetails.mockResolvedValue(null);

    await expect(
      controller.getPurchaseDetails(validUuid, tenantId, mockRequest as any)
    ).rejects.toThrow(NotFoundException);
  });

  it('should call execute on use case when creating products', async () => {
    const dto = {
      sku: 'SKU-123',
      name: 'Test Product',
      costUsd: 10,
      priceUsd: 20,
      taxRate: 16,
      initialStock: 100,
    };
    const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const mockRequest = {
      user: {
        tenant_id: tenantId,
      },
    };

    await controller.createProduct(tenantId, [dto], mockRequest as any);

    expect(useCase.execute).toHaveBeenCalledWith(tenantId, [dto], expect.anything());
  });

  it('should call execute on registerPurchaseUseCase when registering purchase', async () => {
    const dto = {
      invoiceNumber: 'INV-123',
      supplierName: 'Supplier X',
      items: [
        { productId: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33', quantity: 5, unitCostUsd: 10 },
      ],
    };
    const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const mockRequest = {
      user: {
        userId: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
        tenant_id: tenantId,
      },
    };

    await controller.registerPurchase(tenantId, dto, mockRequest as any);

    expect(registerPurchaseUseCase.execute).toHaveBeenCalledWith(
      tenantId,
      'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      dto,
    );
  });

  describe('updateProduct (PUT / PATCH)', () => {
    it('should successfully update product using user edit payload', async () => {
      const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
      const productId = '85662d3e-b937-49ca-8d27-b8e2016cde0a';
      const userPayload = {
        name: 'Aceite Mazeite Maíz 1 Litro',
        costUsd: 13.2,
        priceUsd: 24.1,
        taxRate: 16,
        categoryId: 'e9a53879-d4fb-4322-951a-45d450b6a744',
        unitOfMeasure: 'litros',
        variations: [],
        advancedFields: {
          expiration_date: '',
          location: '',
          security_stock: 0,
          description: '',
        },
      };

      const mockRequest = {
        user: {
          sub: 'u1',
          tenant_id: tenantId,
        },
      };

      (updateUseCase.execute as jest.Mock).mockResolvedValue({
        id: productId,
        ...userPayload,
      });

      const res = await controller.updateProduct(productId, tenantId, userPayload as any, mockRequest as any);

      expect(updateUseCase.execute).toHaveBeenCalledWith(
        productId, 
        userPayload, 
        { id: 'u1', name: undefined }
      );
      expect(res).toHaveProperty('id', productId);
      expect(res.name).toBe('Aceite Mazeite Maíz 1 Litro');

      const resPut = await controller.updateProductPut(productId, tenantId, userPayload as any, mockRequest as any);
      expect(resPut).toHaveProperty('id', productId);
    });
  });

  describe('assembleBundle (POST /inventory/products/:id/assemble)', () => {
    it('should call assembleBundleUseCase.execute with correct parameters', async () => {
      const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
      const productId = '85662d3e-b937-49ca-8d27-b8e2016cde0a';
      const userId = 'user-test-uuid';
      const dto = {
        warehouseId: 'wh-test-uuid',
        bundlesToAssemble: 2,
        notes: 'Armado de combo test',
      };
      const mockRequest = {
        user: {
          sub: userId,
          tenant_id: tenantId,
        },
      };

      assembleBundleUseCase.execute.mockResolvedValueOnce({
        message: 'Se armaron exitosamente 2 bulto(s).',
        bundles_assembled: 2,
      });

      const res = await controller.assembleBundle(productId, tenantId, mockRequest as any, dto as any);

      expect(assembleBundleUseCase.execute).toHaveBeenCalledWith(
        tenantId,
        userId,
        productId,
        dto
      );
      expect(res).toEqual({
        message: 'Se armaron exitosamente 2 bulto(s).',
        bundles_assembled: 2,
      });
    });
  });
});
