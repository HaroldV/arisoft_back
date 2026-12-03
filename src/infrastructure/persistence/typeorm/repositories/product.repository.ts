import { Injectable, Inject, Scope } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { REQUEST } from '@nestjs/core';
import { Product } from '../../../../domain/entities/product.entity';
import { StockMove } from '../../../../domain/entities/stock-move.entity';
import { WarehouseLocation } from '../../../../domain/entities/warehouse-location.entity';
import { Branch } from '../../../../domain/entities/branch.entity';
import { User } from '../../../../domain/entities/user.entity';
import { Category } from '../../../../domain/entities/category.entity';
import { ProductComponent } from '../../../../domain/entities/product-component.entity';
import { BACKEND_SYSTEM_CONSTANTS } from '../../../../domain/constants/domain.constants';
import { BaseTenantRepository } from './base-tenant.repository';

@Injectable({ scope: Scope.REQUEST })
export class ProductRepository extends BaseTenantRepository<Product> {
  constructor(
    @InjectRepository(Product)
    private readonly productRepository: Repository<Product>,
    @Inject(REQUEST) request: any,
  ) {
    const tenantId = 
      request?.user?.tenant_id || 
      request?.tenant_id || 
      request?.headers?.['x-tenant-id'] || 
      request?.headers?.['X-Tenant-Id'] || 
      BACKEND_SYSTEM_CONSTANTS.DEFAULT_SYSTEM_TENANT_ID;
    super(tenantId);
  }

  async findBySkus(skus: string[]): Promise<Product[]> {
    if (skus.length === 0) return [];
    const conditions = this.enforceTenantCondition({});
    return this.productRepository.find({
      where: {
        ...conditions,
        sku: In(skus),
      },
    });
  }

  async findById(id: string, tenantId?: string): Promise<Product | null> {
    const conditions = tenantId ? { id, tenant_id: tenantId } : this.enforceTenantCondition({ id });
    return this.productRepository.findOne({ where: conditions });
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const conditions = this.enforceTenantCondition({});
    return this.productRepository.find({
      where: {
        ...conditions,
        id: In(ids),
      },
    });
  }

  async findByTenant(tenantId: string): Promise<Product[]> {
    const conditions = this.enforceTenantCondition({});
    return this.productRepository.find({ where: conditions });
  }

  async save(product: Product): Promise<Product> {
    product.tenant_id = this.tenantId;
    return this.productRepository.save(product);
  }

  async saveMany(products: Product[]): Promise<Product[]> {
    for (const product of products) {
      product.tenant_id = this.tenantId;
    }
    return this.productRepository.save(products);
  }

  async softDelete(id: string): Promise<void> {
    const conditions = this.enforceTenantCondition({ id });
    await this.productRepository.softDelete(conditions);
  }

  async findProductsWithStock(filters: { sku?: string; name?: string; warehouseId?: string } = {}): Promise<Product[]> {
    const query = this.productRepository
      .createQueryBuilder('product');

    if (filters.warehouseId) {
      query.leftJoin(
        StockMove,
        'move',
        'move.product_id = product.id AND (move.warehouse_location_id = :warehouseId OR move.warehouse_location_id IS NULL)',
        { warehouseId: filters.warehouseId }
      );
    } else {
      query.leftJoin(StockMove, 'move', 'move.product_id = product.id');
    }

    query
      .leftJoin(Category, 'cat', 'cat.id = product.category_id')
      .leftJoin(User, 'creator', 'creator.id = product.created_by_user_id')
      .leftJoin(User, 'updater', 'updater.id = product.updated_by_user_id')
      .select('product.id', 'id')
      .addSelect('product.tenant_id', 'tenant_id')
      .addSelect('product.sku', 'sku')
      .addSelect('product.name', 'name')
      .addSelect('product.description', 'description')
      .addSelect('product.cost_usd', 'cost_usd')
      .addSelect('product.price_usd', 'price_usd')
      .addSelect('product.tax_rate', 'tax_rate')
      .addSelect('product.tax_type', 'tax_type')
      .addSelect('product.product_type', 'product_type')
      .addSelect('product.is_perishable', 'is_perishable')
      .addSelect('product.has_batch_control', 'has_batch_control')
      .addSelect('product.image_url', 'image_url')
      .addSelect('product.created_by_user_id', 'created_by_user_id')
      .addSelect('creator.full_name', 'created_by_user_name')
      .addSelect('product.updated_by_user_id', 'updated_by_user_id')
      .addSelect('updater.full_name', 'updated_by_user_name')
      .addSelect('product.unit_of_measure', 'unit_of_measure')
      .addSelect('cat.name', 'category')
      .addSelect('product.category_id', 'category_id')
      .addSelect('product.variations', 'variations')
      .addSelect('product.advanced_fields', 'advanced_fields')
      .addSelect('product.created_at', 'created_at')
      .addSelect('product.updated_at', 'updated_at')
      .addSelect('COALESCE(SUM(move.quantity), 0)', 'current_stock')
      .where('product.tenant_id = :tenantId', { tenantId: this.tenantId })
      .andWhere('product.deleted_at IS NULL');

    if (filters.sku) {
      query.andWhere('product.sku ILIKE :sku', { sku: `%${filters.sku.trim()}%` });
    }

    if (filters.name) {
      query.andWhere('(product.name ILIKE :name OR product.sku ILIKE :name)', { name: `%${filters.name.trim()}%` });
    }

    query.groupBy(
      'product.id, cat.name, creator.full_name, updater.full_name, product.tenant_id, product.sku, product.name, product.description, product.cost_usd, product.price_usd, product.tax_rate, product.tax_type, product.product_type, product.is_perishable, product.has_batch_control, product.image_url, product.created_by_user_id, product.updated_by_user_id, product.unit_of_measure, product.category_id, product.variations, product.advanced_fields, product.created_at, product.updated_at'
    );

    const rawResults = await query.getRawMany();

    // Query stock breakdown per warehouse location for these products
    let warehouseStockMap = new Map<string, { warehouse_id: string; warehouse_name: string; branch_name?: string; stock: number }[]>();
    if (rawResults.length > 0) {
      const productIds = rawResults.map(r => r.id);
      try {
        const whStockQuery = this.productRepository.manager
          .createQueryBuilder(StockMove, 'move')
          .innerJoin(WarehouseLocation, 'wh', 'wh.id = move.warehouse_location_id')
          .leftJoin(Branch, 'branch', 'branch.default_warehouse_id = wh.id AND branch.tenant_id = :tenantId', { tenantId: this.tenantId })
          .select('move.product_id', 'productId')
          .addSelect('move.warehouse_location_id', 'warehouseId')
          .addSelect('wh.name', 'warehouseName')
          .addSelect('branch.name', 'branchName')
          .addSelect('SUM(move.quantity)', 'stock')
          .where('move.tenant_id = :tenantId', { tenantId: this.tenantId })
          .andWhere('move.product_id IN (:...productIds)', { productIds })
          .groupBy('move.product_id, move.warehouse_location_id, wh.name, branch.name');

        const whStockResults = await whStockQuery.getRawMany();
        for (const ws of whStockResults) {
          const pId = ws.productId;
          const parsedStock = parseInt(ws.stock, 10) || 0;
          if (!warehouseStockMap.has(pId)) {
            warehouseStockMap.set(pId, []);
          }
          warehouseStockMap.get(pId)!.push({
            warehouse_id: ws.warehouseId,
            warehouse_name: ws.warehouseName,
            branch_name: ws.branchName || undefined,
            stock: parsedStock,
          });
        }
      } catch (err) {
        // Fallback gracefully in case joins or tables differ in test environments
      }
    }

    // Calcular stock teórico para productos compuestos (COMPOUND)
    const compoundProducts = rawResults.filter(r => (r.product_type || '').toUpperCase() === 'COMPOUND');
    const theoreticalStockMap = new Map<string, number>();
    const compoundWarehouseStockMap = new Map<string, { warehouse_id: string; warehouse_name: string; branch_name?: string; stock: number }[]>();

    if (compoundProducts.length > 0) {
      const parentIds = compoundProducts.map(cp => cp.id);
      try {
        const components = await this.productRepository.manager
          .createQueryBuilder(ProductComponent, 'pc')
          .select('pc.parent_product_id', 'parentId')
          .addSelect('pc.child_product_id', 'childId')
          .addSelect('pc.quantity', 'quantity')
          .where('pc.tenant_id = :tenantId', { tenantId: this.tenantId })
          .andWhere('pc.parent_product_id IN (:...parentIds)', { parentIds })
          .getRawMany();

        if (components.length > 0) {
          const childIds = Array.from(new Set(components.map(c => c.childId)));
          
          // Obtener stock de los productos hijos por almacén
          const childStockWhQuery = this.productRepository.manager
            .createQueryBuilder(StockMove, 'move')
            .innerJoin(WarehouseLocation, 'wh', 'wh.id = move.warehouse_location_id')
            .leftJoin(Branch, 'branch', 'branch.default_warehouse_id = wh.id AND branch.tenant_id = :tenantId', { tenantId: this.tenantId })
            .select('move.product_id', 'productId')
            .addSelect('move.warehouse_location_id', 'warehouseId')
            .addSelect('wh.name', 'warehouseName')
            .addSelect('branch.name', 'branchName')
            .addSelect('SUM(move.quantity)', 'stock')
            .where('move.tenant_id = :tenantId', { tenantId: this.tenantId })
            .andWhere('move.product_id IN (:...childIds)', { childIds })
            .groupBy('move.product_id, move.warehouse_location_id, wh.name, branch.name');

          if (filters.warehouseId) {
            childStockWhQuery.andWhere('move.warehouse_location_id = :warehouseId', { warehouseId: filters.warehouseId });
          }

          const childWhStocksRaw = await childStockWhQuery.getRawMany();

          // childWhMap: childId -> Map(warehouseId -> { stock, warehouseName, branchName })
          const childWhMap = new Map<string, Map<string, { stock: number; warehouseName: string; branchName?: string }>>();
          const allWhInfo = new Map<string, { name: string; branchName?: string }>();

          for (const item of childWhStocksRaw) {
            if (!childWhMap.has(item.productId)) {
              childWhMap.set(item.productId, new Map());
            }
            const parsedStock = parseInt(item.stock, 10) || 0;
            childWhMap.get(item.productId)!.set(item.warehouseId, {
              stock: parsedStock,
              warehouseName: item.warehouseName,
              branchName: item.branchName || undefined,
            });
            allWhInfo.set(item.warehouseId, {
              name: item.warehouseName,
              branchName: item.branchName || undefined,
            });
          }

          // Agrupar componentes por padre y calcular el mínimo cociente por almacén y global
          const compByParent = new Map<string, { childId: string; quantity: number }[]>();
          for (const c of components) {
            if (!compByParent.has(c.parentId)) compByParent.set(c.parentId, []);
            compByParent.get(c.parentId)!.push({
              childId: c.childId,
              quantity: parseFloat(c.quantity) || 1,
            });
          }

          for (const [parentId, comps] of compByParent.entries()) {
            const whStocksForParent: { warehouse_id: string; warehouse_name: string; branch_name?: string; stock: number }[] = [];
            let totalCombosAcrossWarehouses = 0;

            for (const [whId, whMeta] of allWhInfo.entries()) {
              let minCombosInWh = Infinity;
              for (const comp of comps) {
                const childStock = childWhMap.get(comp.childId)?.get(whId)?.stock || 0;
                const reqQty = Number(comp.quantity);
                if (reqQty <= 0) continue;
                const possible = Math.floor(childStock / reqQty);
                if (possible < minCombosInWh) {
                  minCombosInWh = possible;
                }
              }
              const whPossibleCombos = minCombosInWh === Infinity ? 0 : Math.max(0, minCombosInWh);
              if (whPossibleCombos > 0) {
                whStocksForParent.push({
                  warehouse_id: whId,
                  warehouse_name: whMeta.name,
                  branch_name: whMeta.branchName,
                  stock: whPossibleCombos,
                });
                totalCombosAcrossWarehouses += whPossibleCombos;
              }
            }

            compoundWarehouseStockMap.set(parentId, whStocksForParent);
            theoreticalStockMap.set(parentId, totalCombosAcrossWarehouses);
          }
        }
      } catch (err) {
        // En caso de tabla no migrada en algún entorno de prueba
      }
    }

    return rawResults.map(r => {
      const isCompound = (r.product_type || '').toUpperCase() === 'COMPOUND';
      const pWhStocks = warehouseStockMap.get(r.id) || [];
      const physicalStock = parseInt(r.current_stock, 10) || 0;
      const theoreticalStock = isCompound ? (theoreticalStockMap.get(r.id) ?? 0) : physicalStock;
      const theoreticalWarehouseStocks = isCompound ? (compoundWarehouseStockMap.get(r.id) || []) : pWhStocks;
      const globalStock = pWhStocks.reduce((sum, item) => sum + item.stock, 0);

      return new Product({
        id: r.id,
        tenant_id: r.tenant_id,
        sku: r.sku,
        name: r.name,
        description: r.description,
        cost_usd: parseFloat(r.cost_usd),
        price_usd: parseFloat(r.price_usd),
        tax_rate: parseFloat(r.tax_rate),
        tax_type: r.tax_type,
        product_type: r.product_type || 'SIMPLE',
        is_perishable: r.is_perishable,
        has_batch_control: r.has_batch_control,
        image_url: r.image_url,
        imageUrl: r.image_url,
        created_by_user_id: r.created_by_user_id,
        created_by_user_name: r.created_by_user_name,
        updated_by_user_id: r.updated_by_user_id,
        updated_by_user_name: r.updated_by_user_name,
        unit_of_measure: r.unit_of_measure,
        category: r.category,
        category_id: r.category_id,
        variations: r.variations,
        advanced_fields: r.advanced_fields,
        current_stock: physicalStock,
        global_stock: globalStock,
        warehouse_stocks: pWhStocks,
        theoretical_stock: theoreticalStock,
        theoretical_warehouse_stocks: theoreticalWarehouseStocks,
        created_at: new Date(r.created_at),
        updated_at: new Date(r.updated_at),
      });
    });
  }

  async getPhysicalStockForWarehouse(productId: string, warehouseId: string, tenantId?: string): Promise<number> {
    const targetTenantId = tenantId || this.tenantId;
    const result = await this.productRepository.manager
      .createQueryBuilder(StockMove, 'move')
      .select('COALESCE(SUM(move.quantity), 0)', 'stock')
      .where('move.product_id = :productId', { productId })
      .andWhere('move.warehouse_location_id = :warehouseId', { warehouseId })
      .andWhere('move.tenant_id = :tenantId', { tenantId: targetTenantId })
      .getRawOne();

    return parseInt(result?.stock || '0', 10);
  }

  async getStockForWarehouse(productId: string, warehouseId: string, tenantId?: string): Promise<number> {
    const targetTenantId = tenantId || this.tenantId;

    // Verificar si el producto es de tipo COMPOUND (inventario teórico)
    const product = await this.productRepository.findOne({
      where: { id: productId, tenant_id: targetTenantId },
    });

    if (product && (product.product_type || '').toUpperCase() === 'COMPOUND') {
      const components = await this.productRepository.manager
        .createQueryBuilder(ProductComponent, 'pc')
        .select('pc.child_product_id', 'childId')
        .addSelect('pc.quantity', 'quantity')
        .where('pc.tenant_id = :tenantId', { tenantId: targetTenantId })
        .andWhere('pc.parent_product_id = :productId', { productId })
        .getRawMany();

      if (components.length === 0) return 0;

      let minPossibleCombos = Infinity;
      for (const comp of components) {
        const childStockResult = await this.productRepository.manager
          .createQueryBuilder(StockMove, 'move')
          .select('COALESCE(SUM(move.quantity), 0)', 'stock')
          .where('move.product_id = :childId', { childId: comp.childId })
          .andWhere('(move.warehouse_location_id = :warehouseId OR move.warehouse_location_id IS NULL)', { warehouseId })
          .andWhere('move.tenant_id = :tenantId', { tenantId: targetTenantId })
          .getRawOne();

        const childStock = parseInt(childStockResult?.stock || '0', 10);
        const reqQty = Number(comp.quantity);
        if (reqQty <= 0) continue;
        const possible = Math.floor(childStock / reqQty);
        if (possible < minPossibleCombos) {
          minPossibleCombos = possible;
        }
      }

      return minPossibleCombos === Infinity ? 0 : Math.max(0, minPossibleCombos);
    }

    const result = await this.productRepository.manager
      .createQueryBuilder(StockMove, 'move')
      .select('COALESCE(SUM(move.quantity), 0)', 'stock')
      .where('move.product_id = :productId', { productId })
      .andWhere('(move.warehouse_location_id = :warehouseId OR move.warehouse_location_id IS NULL)', { warehouseId })
      .andWhere('move.tenant_id = :tenantId', { tenantId: targetTenantId })
      .getRawOne();

    return parseInt(result?.stock || '0', 10);
  }
}
