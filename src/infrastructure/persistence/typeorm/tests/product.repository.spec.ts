import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { REQUEST } from '@nestjs/core';
import { ProductRepository } from '../repositories/product.repository';
import { Product } from '../../../../domain/entities/product.entity';

describe('ProductRepository', () => {
  let repository: ProductRepository;
  let mockTypeormRepository: jest.Mocked<Repository<Product>>;

  beforeEach(async () => {
    mockTypeormRepository = {
      find: jest.fn(),
      save: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductRepository,
        {
          provide: getRepositoryToken(Product),
          useValue: mockTypeormRepository,
        },
        {
          provide: REQUEST,
          useValue: { tenant_id: 'tenant-1' },
        },
      ],
    }).compile();

    repository = await module.resolve<ProductRepository>(ProductRepository);
  });

  it('should be defined', () => {
    expect(repository).toBeDefined();
  });

  it('should find products by tenant', async () => {
    const mockProducts = [new Product({ id: '1', tenant_id: 'tenant-1' } as any)];
    mockTypeormRepository.find.mockResolvedValue(mockProducts);

    const result = await repository.findByTenant('tenant-1');
    expect(result).toEqual(mockProducts);
    expect(mockTypeormRepository.find).toHaveBeenCalledWith({
      where: { tenant_id: 'tenant-1' },
    });
  });

  it('should save a product', async () => {
    const product = new Product({ sku: 'SKU-1' } as any);
    mockTypeormRepository.save.mockResolvedValue(product);

    const result = await repository.save(product);
    expect(result).toEqual(product);
    expect(mockTypeormRepository.save).toHaveBeenCalledWith(product);
  });

  it('should call query builder to find products with stock', async () => {
    const mockQueryBuilder: any = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        {
          id: '1',
          tenant_id: 'tenant-1',
          sku: 'SKU-1',
          name: 'Product 1',
          description: 'Desc 1',
          cost_usd: '10.0000',
          price_usd: '20.0000',
          tax_rate: '16.00',
          current_stock: '150',
          created_at: new Date(),
          updated_at: new Date(),
        },
      ]),
    };

    mockTypeormRepository.createQueryBuilder = jest.fn().mockReturnValue(mockQueryBuilder);

    const result = await repository.findProductsWithStock({ sku: 'SKU-1', name: 'Product' });

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('1');
    expect(result[0].current_stock).toBe(150);
    expect(result[0].price_usd).toBe(20);
    expect(mockQueryBuilder.leftJoin).toHaveBeenCalled();
    expect(mockQueryBuilder.andWhere).toHaveBeenCalledTimes(3); // deleted_at + sku + name
  });

  it('should call query builder to find all products with stock when no filters are passed', async () => {
    const mockQueryBuilder: any = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        {
          id: '1',
          tenant_id: 'tenant-1',
          sku: 'SKU-1',
          name: 'Product 1',
          description: 'Desc 1',
          cost_usd: '10.0000',
          price_usd: '20.0000',
          tax_rate: '16.00',
          current_stock: '150',
          created_at: new Date(),
          updated_at: new Date(),
        },
      ]),
    };

    mockTypeormRepository.createQueryBuilder = jest.fn().mockReturnValue(mockQueryBuilder);

    const result = await repository.findProductsWithStock({}); // empty filters

    expect(result).toHaveLength(1);
    expect(mockQueryBuilder.leftJoin).toHaveBeenCalled();
    expect(mockQueryBuilder.andWhere).toHaveBeenCalledTimes(1); // only deleted_at IS NULL
  });

  describe('COMPOUND product stock and warehouse stock lookups', () => {
    it('should calculate physical stock for warehouse correctly', async () => {
      const mockMoveQb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ stock: '12' }),
      };

      (mockTypeormRepository as any).manager = {
        createQueryBuilder: jest.fn().mockReturnValue(mockMoveQb),
      };

      const stock = await repository.getPhysicalStockForWarehouse('p-1', 'wh-1', 'tenant-1');
      expect(stock).toBe(12);
      expect(mockMoveQb.andWhere).toHaveBeenCalledWith('move.warehouse_location_id = :warehouseId', { warehouseId: 'wh-1' });
    });

    it('should return theoretical capacity for COMPOUND product in getStockForWarehouse', async () => {
      mockTypeormRepository.findOne = jest.fn().mockResolvedValue({
        id: 'compound-1',
        name: 'Combo Especial',
        product_type: 'COMPOUND',
      } as any);

      const mockComponentQb = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([
          { childId: 'child-1', quantity: '2' },
          { childId: 'child-2', quantity: '1' },
        ]),
      };

      const mockChildMoveQb1 = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ stock: '10' }), // 10 / 2 = 5 combos
      };

      const mockChildMoveQb2 = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ stock: '3' }),  // 3 / 1 = 3 combos (cuello de botella)
      };

      let callCount = 0;
      (mockTypeormRepository as any).manager = {
        createQueryBuilder: jest.fn().mockImplementation(() => {
          callCount++;
          if (callCount === 1) return mockComponentQb;
          if (callCount === 2) return mockChildMoveQb1;
          return mockChildMoveQb2;
        }),
      };

      const possibleCombos = await repository.getStockForWarehouse('compound-1', 'wh-1', 'tenant-1');
      expect(possibleCombos).toBe(3); // bottleneck is child-2 with 3
    });

    it('should calculate theoretical_stock and theoretical_warehouse_stocks correctly in findProductsWithStock for COMPOUND products', async () => {
      const mockCompoundResults = [
        {
          id: 'compound-prod-100',
          tenant_id: 'tenant-1',
          sku: 'COMBO-ACEITE-5L-FILTRO',
          name: 'Combo de Aceite 5L con Filtro',
          description: 'Combo',
          cost_usd: '81.70',
          price_usd: '95.00',
          tax_rate: '16.00',
          tax_type: 'TAXABLE',
          product_type: 'COMPOUND',
          is_perishable: false,
          has_batch_control: false,
          image_url: null,
          created_by_user_id: 'user-1',
          updated_by_user_id: null,
          unit_of_measure: 'unidades',
          category: 'Autopartes',
          category_id: 'cat-1',
          variations: [],
          advanced_fields: {},
          current_stock: '0',
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      const mockProductQb = {
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(mockCompoundResults),
      };

      mockTypeormRepository.createQueryBuilder = jest.fn().mockReturnValue(mockProductQb);

      const mockComponentsForCompound = [
        { parentId: 'compound-prod-100', childId: 'child-oil', quantity: '5' },
        { parentId: 'compound-prod-100', childId: 'child-filter', quantity: '1' },
      ];

      const mockChildStockMovesRaw = [
        { productId: 'child-oil', warehouseId: 'wh-a', warehouseName: 'Almacen A', branchName: 'Sucursal A', stock: '24' }, // 24 / 5 = 4
        { productId: 'child-filter', warehouseId: 'wh-a', warehouseName: 'Almacen A', branchName: 'Sucursal A', stock: '50' }, // 50 / 1 = 50
      ];

      const mockManagerQb = {
        innerJoin: jest.fn().mockReturnThis(),
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn(),
      };

      let managerCallIndex = 0;
      (mockTypeormRepository as any).manager = {
        createQueryBuilder: jest.fn().mockImplementation(() => {
          managerCallIndex++;
          if (managerCallIndex === 1) {
            // whStockQuery for physical stock of parents
            return {
              ...mockManagerQb,
              getRawMany: jest.fn().mockResolvedValue([]),
            };
          }
          if (managerCallIndex === 2) {
            // components query
            return {
              ...mockManagerQb,
              getRawMany: jest.fn().mockResolvedValue(mockComponentsForCompound),
            };
          }
          // childStockWhQuery for child components
          return {
            ...mockManagerQb,
            getRawMany: jest.fn().mockResolvedValue(mockChildStockMovesRaw),
          };
        }),
      };

      const products = await repository.findProductsWithStock({ warehouseId: 'wh-a' });
      expect(products).toHaveLength(1);
      const combo = products[0];
      expect(combo.sku).toBe('COMBO-ACEITE-5L-FILTRO');
      expect(combo.product_type).toBe('COMPOUND');
      expect(combo.theoretical_stock).toBe(4);
      expect(combo.theoretical_warehouse_stocks).toHaveLength(1);
      expect(combo.theoretical_warehouse_stocks![0].warehouse_id).toBe('wh-a');
      expect(combo.theoretical_warehouse_stocks![0].stock).toBe(4);
    });
  });
});
