import { UpdateProductUseCase } from '../update-product.use-case';
import { Product } from '../../../../domain/entities/product.entity';

describe('UpdateProductUseCase - Lock Arbitrary Stock Editing (TK-03)', () => {
  let useCase: UpdateProductUseCase;
  let mockProductRepo: any;
  let mockStockMoveRepo: any;
  let mockCategoryRepo: any;

  beforeEach(() => {
    mockProductRepo = {
      findById: jest.fn().mockResolvedValue(
        new Product({
          id: 'prod-uuid-1',
          sku: 'SKU-ORIGINAL',
          name: 'Producto Original',
          cost_usd: 10,
          price_usd: 15,
          current_stock: 50,
        }),
      ),
      save: jest.fn().mockImplementation((p) => Promise.resolve(p)),
    };
    mockStockMoveRepo = {
      hasSales: jest.fn().mockResolvedValue(false),
    };
    mockCategoryRepo = {
      findOrCreateByName: jest.fn(),
    };

    useCase = new UpdateProductUseCase(mockProductRepo, mockStockMoveRepo, mockCategoryRepo);
  });

  it('should ignore any arbitrary stock modification in UpdateProductDto and preserve catalog stock', async () => {
    const maliciousPayload: any = {
      name: 'Producto Renombrado',
      priceUsd: 20,
      current_stock: 9999, // Should NOT overwrite actual stock
      stock: 9999,
    };

    const updated = await useCase.execute('prod-uuid-1', maliciousPayload);
    expect(updated.name).toBe('Producto Renombrado');
    expect(updated.price_usd).toBe(20);
    // Stock remains intact
    expect(updated.current_stock).toBe(50);
  });
});
