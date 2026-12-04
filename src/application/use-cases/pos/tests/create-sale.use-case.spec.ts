import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CreateSaleUseCase } from '../create-sale.use-case';
import { SaleRepository } from '../../../../infrastructure/persistence/typeorm/repositories/sale.repository';
import { ProductRepository } from '../../../../infrastructure/persistence/typeorm/repositories/product.repository';
import { StockMoveRepository } from '../../../../infrastructure/persistence/typeorm/repositories/stock-move.repository';
import { TenantRepository } from '../../../../infrastructure/persistence/typeorm/repositories/tenant.repository';
import { Product } from '../../../../domain/entities/product.entity';
import { Tenant } from '../../../../domain/entities/tenant.entity';
import { StockMoveType } from '../../../../domain/entities/stock-move.entity';
import { TenantFiscalRangeRepository } from '../../../../infrastructure/persistence/typeorm/repositories/tenant-fiscal-range.repository';
import { CashShiftRepository } from '../../../../infrastructure/persistence/typeorm/repositories/cash-shift.repository';
import { CashShift } from '../../../../domain/entities/cash-shift.entity';

describe('CreateSaleUseCase', () => {
  let useCase: CreateSaleUseCase;
  let saleRepo: jest.Mocked<SaleRepository>;
  let productRepo: jest.Mocked<ProductRepository>;
  let stockMoveRepo: jest.Mocked<StockMoveRepository>;
  let tenantRepo: jest.Mocked<TenantRepository>;
  let tenantFiscalRangeRepo: jest.Mocked<TenantFiscalRangeRepository>;
  let mockManager: any;
  let mockDataSource: any;

  const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
  const userId = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
  const productId1 = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';
  const productId2 = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44';

  beforeEach(async () => {
    const mockSaleRepo = {
      save: jest.fn(),
      findById: jest.fn(),
    };
    const mockProductRepo = {
      findByIds: jest.fn(),
    };
    const mockStockMoveRepo = {
      getCurrentStocks: jest.fn(),
      save: jest.fn(),
    };
    const mockTenantRepo = {
      findById: jest.fn(),
    };
    const mockTenantFiscalRangeRepo = {
      getNextRangeNumbers: jest.fn().mockResolvedValue({ documentNumber: 'FACT-00000001', controlNumber: '00-00000001' }),
    };
    const mockCashShiftRepo = {
      findActiveShift: jest.fn().mockResolvedValue(new CashShift({ id: 'active-shift-id', status: 'OPEN' })),
    };

    mockManager = {
      save: jest.fn().mockImplementation(async (entityClass, data) => ({ ...data, id: 'saved-sale-id' })),
      findOne: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      count: jest.fn().mockResolvedValue(0),
    };

    mockDataSource = {
      transaction: jest.fn().mockImplementation(async (cb) => cb(mockManager)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreateSaleUseCase,
        { provide: SaleRepository, useValue: mockSaleRepo },
        { provide: ProductRepository, useValue: mockProductRepo },
        { provide: StockMoveRepository, useValue: mockStockMoveRepo },
        { provide: TenantRepository, useValue: mockTenantRepo },
        { provide: TenantFiscalRangeRepository, useValue: mockTenantFiscalRangeRepo },
        { provide: CashShiftRepository, useValue: mockCashShiftRepo },
        { provide: DataSource, useValue: mockDataSource },
      ],
    }).compile();

    useCase = module.get<CreateSaleUseCase>(CreateSaleUseCase);
    saleRepo = module.get(SaleRepository);
    productRepo = module.get(ProductRepository);
    stockMoveRepo = module.get(StockMoveRepository);
    tenantRepo = module.get(TenantRepository);
    tenantFiscalRangeRepo = module.get(TenantFiscalRangeRepository);
  });

  it('should successfully register a sale when stock is sufficient', async () => {
    const dto = {
      exchangeRateApplied: 36.5,
      items: [
        { productId: productId1, quantity: 2 },
        { productId: productId2, quantity: 1 },
      ],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([
      new Product({ id: productId1, price_usd: 10, cost_usd: 8 } as any),
      new Product({ id: productId2, price_usd: 20, cost_usd: 16 } as any),
    ]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5);
    stockMap.set(productId2, 2);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    const result = await useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: [] }, dto);

    expect(result.message).toBe('Sale registered successfully');
    expect(result.totalAmountUsd).toBe(2 * 10 + 1 * 20); // 40
    expect(mockManager.save).toHaveBeenCalledTimes(6); // 1 Sale + 2 SaleItem + 2 StockMove + 1 SalePayment
  });

  it('should throw BadRequestException if stock is insufficient and allow_negative_stock is false', async () => {
    const dto = {
      items: [{ productId: productId1, quantity: 10 }],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 10, cost_usd: 8 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5); // only 5 available
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    await expect(useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: [] }, dto)).rejects.toThrow(BadRequestException);
  });

  it('should successfully sell with negative stock if allow_negative_stock is true and justification is provided', async () => {
    const dto = {
      negativeStockJustification: 'Customer urgent purchase',
      items: [{ productId: productId1, quantity: 10 }],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: true } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 10, cost_usd: 8 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 2); // only 2 available, remanent is -8
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    const result = await useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: [] }, dto);

    expect(result.message).toBe('Sale registered successfully');
    expect(mockManager.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: StockMoveType.SALE,
        justification: 'Customer urgent purchase',
      }),
    );
  });

  it('should throw BadRequestException if stock is negative and justification is omitted', async () => {
    const dto = {
      items: [{ productId: productId1, quantity: 10 }], // no justification
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: true } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 10, cost_usd: 8 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 2);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    await expect(useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: [] }, dto)).rejects.toThrow(BadRequestException);
  });

  it('should apply discount successfully if user has permission pos:discount', async () => {
    const dto = {
      discountPercent: 10,
      items: [{ productId: productId1, quantity: 2 }],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 10, cost_usd: 8 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    const result = await useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: ['pos:discount'] }, dto);
    expect(result.totalAmountUsd).toBe(18); // (2 * 10) * 0.9 = 18
  });

  it('should successfully register sale with bank account payment and create bank movement', async () => {
    const bankAccountId = 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a55';
    const dto = {
      exchangeRateApplied: 36.5,
      items: [{ productId: productId1, quantity: 2 }],
      payments: [
        {
          paymentMethod: 'ZELLE',
          amountOriginal: 20.0,
          currency: 'USD',
          bankAccountId,
          senderIdentifier: 'cliente.zelle@gmail.com',
          transactionReference: 'CONF-12345',
        },
      ],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 10, cost_usd: 8 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    mockManager.findOne = jest.fn().mockImplementation(async (entityClass, options) => {
      if (options?.where?.id === bankAccountId) {
        return { id: bankAccountId, name: 'Zelle Chase', current_balance: 100.0, is_active: true };
      }
      return null;
    });

    const result = await useCase.execute(tenantId, { id: userId, role: 'OWNER', permissions: [] }, dto as any);
    expect(result.saleId).toBe('saved-sale-id');
    expect(mockManager.save).toHaveBeenCalled();
  });

  it('should emit delivery note without consuming invoice fiscal range when documentType is DELIVERY_NOTE', async () => {
    const dto = {
      documentType: 'DELIVERY_NOTE' as const,
      applyTax: false,
      items: [{ productId: productId1, quantity: 1 }],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 15, cost_usd: 10 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);
    mockManager.count = jest.fn().mockResolvedValue(3);

    const result = await useCase.execute(tenantId, { id: userId, role: 'OWNER', permissions: [] }, dto);
    expect(tenantFiscalRangeRepo.getNextRangeNumbers).not.toHaveBeenCalled();
    expect(result.invoiceNumber).toMatch(/^NDE-\d{4}-000004$/);
    expect(result.controlNumber).toBeNull();
    expect(result.totalAmountUsd).toBe(15);

    // Verify CommercialDocument was created for delivery note listing
    const savedCalls = mockManager.save.mock.calls;
    const commercialDocCall = savedCalls.find((call: any[]) => call[0]?.name === 'CommercialDocument' || call[1]?.document_type === 'DELIVERY_NOTE');
    expect(commercialDocCall).toBeDefined();
    expect(commercialDocCall[1].document_number).toMatch(/^NDE-\d{4}-000004$/);
    expect(commercialDocCall[1].status).toBe('DELIVERED');
  });

  it('should calculate and include tax when applyTax is true', async () => {
    const dto = {
      documentType: 'INVOICE' as const,
      applyTax: true,
      items: [{ productId: productId1, quantity: 2 }],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 10, cost_usd: 8, tax_rate: 16 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    const result = await useCase.execute(tenantId, { id: userId, role: 'OWNER', permissions: [] }, dto);
    expect(tenantFiscalRangeRepo.getNextRangeNumbers).toHaveBeenCalled();
    // Subtotal 20 + 16% (3.2) = 23.20
    expect(result.totalAmountUsd).toBe(23.2);
  });

  it('should process change and freight delivery type correctly', async () => {
    const dto = {
      documentType: 'DELIVERY_NOTE' as const,
      applyTax: false,
      deliveryType: 'FREIGHT' as const,
      freightDestination: 'Terminal de Carga Maracay',
      items: [{ productId: productId1, quantity: 1 }],
      exchangeRateApplied: 50,
      payments: [
        {
          paymentMethod: 'CASH_USD',
          amountOriginal: 20,
          currency: 'USD',
        },
      ],
      change: {
        amountOriginal: 250, // 5 USD change in VES (5 * 50)
        currency: 'VES',
      },
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([new Product({ id: productId1, price_usd: 15, cost_usd: 10 } as any)]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 5);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);
    mockManager.count = jest.fn().mockResolvedValue(0);

    const result = await useCase.execute(tenantId, { id: userId, role: 'OWNER', permissions: [] }, dto);
    expect(result.totalAmountUsd).toBe(15);

    // Verify CommercialDocument has freight destination notes
    const savedCalls = mockManager.save.mock.calls;
    const commercialDocCall = savedCalls.find((call: any[]) => call[0]?.name === 'CommercialDocument' || call[1]?.document_type === 'DELIVERY_NOTE');
    expect(commercialDocCall).toBeDefined();
    expect(commercialDocCall[1].notes).toContain('Entrega: Por Flete');
    expect(commercialDocCall[1].notes).toContain('Destino: Terminal de Carga Maracay');

    // Verify Change payment was saved with negative amount
    const changeCall = savedCalls.find((call: any[]) => call[1]?.payment_method === 'CHANGE_VES');
    expect(changeCall).toBeDefined();
    expect(changeCall[1].amount_original).toBe(-250);
    expect(changeCall[1].amount_usd).toBe(-5);
  });

  it('should synchronize items and convert quotation status when quotationId is provided', async () => {
    const quotationId = 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a55';
    const dto = {
      quotationId,
      items: [
        { productId: productId1, quantity: 3 }, // adjusted quantity
      ],
      exchangeRateApplied: 40,
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);
    productRepo.findByIds.mockResolvedValue([
      new Product({ id: productId1, name: 'Prod 1', price_usd: 10, cost_usd: 5 } as any),
    ]);

    const stockMap = new Map<string, number>();
    stockMap.set(productId1, 10);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    const existingQuotation: any = {
      id: quotationId,
      tenant_id: tenantId,
      status: 'SENT',
      items: [{ id: 'item-1', product_id: productId1, quantity: 1 }],
      notes: 'Presupuesto inicial para cliente',
    };

    mockManager.findOne.mockImplementation((entity: any) => {
      if (entity?.name === 'CommercialDocument') {
        return Promise.resolve(existingQuotation);
      }
      return Promise.resolve(null);
    });

    const result = await useCase.execute(tenantId, { id: userId, role: 'OWNER', permissions: [] }, dto);

    expect(result.totalAmountUsd).toBe(30);
    expect(mockManager.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'CommercialDocument' }),
      { where: { id: quotationId, tenant_id: tenantId } },
    );
    expect(mockManager.delete).toHaveBeenCalledWith(expect.anything(), { document_id: quotationId });

    // Verify quotation was updated and saved with CONVERTED status
    expect(existingQuotation.status).toBe('CONVERTED');
    expect(existingQuotation.total_usd).toBe(30);
    expect(existingQuotation.total_bs).toBe(1200); // 30 * 40
    expect(existingQuotation.notes).toContain('Facturada vía Venta Comercial');
  });

  it('should successfully sell a COMPOUND product dynamically by deducting inventory from its child components when physical bundle stock is 0', async () => {
    const compoundProductId = 'compound-prod-1';
    const child1Id = 'child-prod-1';
    const child2Id = 'child-prod-2';

    const dto = {
      items: [{ productId: compoundProductId, quantity: 2 }], // Vendemos 2 combos dinámicos
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);

    const compoundProd = new Product({
      id: compoundProductId,
      name: 'Combo Desayuno',
      price_usd: 15,
      cost_usd: 10,
      product_type: 'COMPOUND',
    } as any);

    const childProd1 = new Product({ id: child1Id, name: 'Harina PAN 1kg', price_usd: 1.5, cost_usd: 1.0, product_type: 'SIMPLE' } as any);
    const childProd2 = new Product({ id: child2Id, name: 'Café 500g', price_usd: 3.0, cost_usd: 2.0, product_type: 'SIMPLE' } as any);

    productRepo.findByIds.mockResolvedValue([compoundProd]);

    const components = [
      { id: 'c1', tenant_id: tenantId, parent_product_id: compoundProductId, child_product_id: child1Id, quantity: 2, unit_cost_at_definition: 1.0, child_product: childProd1 },
      { id: 'c2', tenant_id: tenantId, parent_product_id: compoundProductId, child_product_id: child2Id, quantity: 1, unit_cost_at_definition: 2.0, child_product: childProd2 },
    ];
    const mockComponentRepo = {
      find: jest.fn().mockResolvedValue(components),
      createQueryBuilder: jest.fn().mockReturnValue({
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(components),
      }),
    };
    mockDataSource.getRepository = jest.fn().mockReturnValue(mockComponentRepo);

    // Stock: El combo tiene 0 unidades armadas previamente, pero los hijos tienen stock de sobra
    const stockMap = new Map<string, number>();
    stockMap.set(compoundProductId, 0);
    stockMap.set(child1Id, 10);
    stockMap.set(child2Id, 5);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    const result = await useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: [] }, dto);

    expect(result.message).toBe('Sale registered successfully');
    expect(result.totalAmountUsd).toBe(30);

    const savedStockMoves = mockManager.save.mock.calls
      .filter((call: any[]) => call[0]?.name === 'StockMove' || (call[1]?.quantity < 0 && call[1]?.product_id))
      .map((call: any[]) => call[1]);

    // Verificar que se descontaron los componentes hijos: 2 combos * 2 = -4 de child1, 2 combos * 1 = -2 de child2
    const child1Move = savedStockMoves.find((m: any) => m.product_id === child1Id);
    const child2Move = savedStockMoves.find((m: any) => m.product_id === child2Id);

    expect(child1Move).toBeDefined();
    expect(child1Move.quantity).toBe(-4);
    expect(child2Move).toBeDefined();
    expect(child2Move.quantity).toBe(-2);
  });

  it('should throw BadRequestException if a COMPOUND product components lack sufficient stock', async () => {
    const compoundProductId = 'compound-prod-1';
    const child1Id = 'child-prod-1';

    const dto = {
      items: [{ productId: compoundProductId, quantity: 5 }],
    };

    const tenant = Object.assign(new Tenant(), { id: tenantId, settings: { allow_negative_stock: false } });
    tenantRepo.findById.mockResolvedValue(tenant);

    const compoundProd = new Product({
      id: compoundProductId,
      name: 'Combo Harina x2',
      price_usd: 5,
      cost_usd: 3,
      product_type: 'COMPOUND',
    } as any);

    const childProd = new Product({ id: child1Id, name: 'Harina PAN', price_usd: 1.5, cost_usd: 1.0, product_type: 'SIMPLE' } as any);

    productRepo.findByIds.mockResolvedValue([compoundProd]);

    const components = [
      { id: 'c1', tenant_id: tenantId, parent_product_id: compoundProductId, child_product_id: child1Id, quantity: 2, unit_cost_at_definition: 1.0, child_product: childProd },
    ];
    const mockComponentRepo = {
      find: jest.fn().mockResolvedValue(components),
      createQueryBuilder: jest.fn().mockReturnValue({
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(components),
      }),
    };
    mockDataSource.getRepository = jest.fn().mockReturnValue(mockComponentRepo);

    // Stock: 0 combos armados, y solo 4 unidades del hijo (para 5 combos se requerían 10 unidades)
    const stockMap = new Map<string, number>();
    stockMap.set(compoundProductId, 0);
    stockMap.set(child1Id, 4);
    stockMoveRepo.getCurrentStocks.mockResolvedValue(stockMap);

    await expect(
      useCase.execute(tenantId, { id: userId, role: 'CASHIER', permissions: [] }, dto),
    ).rejects.toThrow(
      'No se puede vender Combo Harina x2: faltan 6 unid. de Harina PAN (disponible: 4, requerido: 10).',
    );
  });
});

