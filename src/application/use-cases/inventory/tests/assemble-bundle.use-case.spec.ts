import { NotFoundException, BadRequestException } from '@nestjs/common';
import { AssembleBundleUseCase } from '../assemble-bundle.use-case';
import { StockMoveType } from '../../../../domain/entities/stock-move.entity';

describe('AssembleBundleUseCase (TDD)', () => {
  let useCase: AssembleBundleUseCase;
  let mockProductRepo: any;
  let mockComponentRepo: any;
  let mockDataSource: any;
  let mockQueryRunner: any;

  const tenantId = 'tenant-123';
  const userId = 'user-456';
  const parentId = 'parent-prod-1';
  const warehouseId = 'wh-main';

  beforeEach(() => {
    mockProductRepo = {
      findById: jest.fn(),
      getStockForWarehouse: jest.fn(),
    };

    mockComponentRepo = {
      findByParentId: jest.fn(),
    };

    mockQueryRunner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      manager: {
        save: jest.fn(),
      },
    };

    mockDataSource = {
      createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
    };

    useCase = new AssembleBundleUseCase(mockProductRepo, mockComponentRepo, mockDataSource);
  });

  it('debe arrojar NotFoundException si el producto no existe', async () => {
    mockProductRepo.findById.mockResolvedValueOnce(null);

    await expect(
      useCase.execute(tenantId, userId, parentId, { warehouseId, bundlesToAssemble: 1 })
    ).rejects.toThrow(NotFoundException);
  });

  it('debe arrojar BadRequestException si el producto no es de tipo COMPOUND', async () => {
    mockProductRepo.findById.mockResolvedValueOnce({
      id: parentId,
      name: 'Refresco Individual',
      product_type: 'SIMPLE',
    });

    await expect(
      useCase.execute(tenantId, userId, parentId, { warehouseId, bundlesToAssemble: 1 })
    ).rejects.toThrow(BadRequestException);
  });

  it('debe arrojar BadRequestException si el producto no tiene componentes definidos', async () => {
    mockProductRepo.findById.mockResolvedValueOnce({
      id: parentId,
      name: 'Bulto Vacío',
      product_type: 'COMPOUND',
    });
    mockComponentRepo.findByParentId.mockResolvedValueOnce([]);

    await expect(
      useCase.execute(tenantId, userId, parentId, { warehouseId, bundlesToAssemble: 1 })
    ).rejects.toThrow(BadRequestException);
  });

  it('debe arrojar BadRequestException si no hay componentes suficientes en el almacén', async () => {
    mockProductRepo.findById.mockResolvedValueOnce({
      id: parentId,
      name: 'Bulto Refrescos',
      product_type: 'COMPOUND',
    });
    mockComponentRepo.findByParentId.mockResolvedValueOnce([
      { child_product_id: 'child-1', quantity: 3, unit_cost_at_definition: 1.0 },
    ]);
    // Stock del hijo en almacén es 2, pero requiere 3 para armar 1 bulto
    mockProductRepo.getStockForWarehouse.mockResolvedValueOnce(2);

    await expect(
      useCase.execute(tenantId, userId, parentId, { warehouseId, bundlesToAssemble: 1 })
    ).rejects.toThrow(BadRequestException);
  });

  it('debe arrojar BadRequestException si se intenta armar cuando el stock armable disponible es 0', async () => {
    mockProductRepo.findById.mockResolvedValueOnce({
      id: parentId,
      name: 'Bulto Refrescos',
      product_type: 'COMPOUND',
    });
    mockComponentRepo.findByParentId.mockResolvedValueOnce([
      { child_product_id: 'child-1', quantity: 3, unit_cost_at_definition: 1.0 },
    ]);
    // Stock del hijo en almacén es 0
    mockProductRepo.getStockForWarehouse.mockResolvedValueOnce(0);

    await expect(
      useCase.execute(tenantId, userId, parentId, { warehouseId, bundlesToAssemble: 1 })
    ).rejects.toThrow(BadRequestException);
  });

  it('debe armar 2 bultos (+2) deduciendo (-6) unidades hijas con transacción ACID', async () => {
    mockProductRepo.findById.mockResolvedValueOnce({
      id: parentId,
      name: 'Bulto Refrescos',
      product_type: 'COMPOUND',
      cost_usd: 6.0,
    });
    mockComponentRepo.findByParentId.mockResolvedValueOnce([
      { child_product_id: 'child-1', quantity: 3, unit_cost_at_definition: 1.0 },
    ]);
    // Stock del hijo en almacén es 10 (alcanza para 2 bultos que requieren 6)
    mockProductRepo.getStockForWarehouse.mockResolvedValueOnce(10);

    const result = await useCase.execute(tenantId, userId, parentId, {
      warehouseId,
      bundlesToAssemble: 2,
      notes: 'Producción de 2 bultos',
    });

    expect(result.bundles_assembled).toBe(2);
    expect(mockQueryRunner.startTransaction).toHaveBeenCalled();
    expect(mockQueryRunner.manager.save).toHaveBeenCalledTimes(2); // 1 deducción del hijo + 1 entrada del padre

    // Verificar deducción de hijo (-6)
    const childDeductionMove = mockQueryRunner.manager.save.mock.calls[0][0];
    expect(childDeductionMove.product_id).toBe('child-1');
    expect(childDeductionMove.type).toBe(StockMoveType.BUNDLE_ASSEMBLY);
    expect(childDeductionMove.quantity).toBe(-6);

    // Verificar ingreso del padre (+2)
    const parentAdditionMove = mockQueryRunner.manager.save.mock.calls[1][0];
    expect(parentAdditionMove.product_id).toBe(parentId);
    expect(parentAdditionMove.type).toBe(StockMoveType.BUNDLE_ASSEMBLY);
    expect(parentAdditionMove.quantity).toBe(2);

    expect(mockQueryRunner.commitTransaction).toHaveBeenCalled();
  });
});
