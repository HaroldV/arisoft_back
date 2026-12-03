import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ProductRepository } from '../../../infrastructure/persistence/typeorm/repositories/product.repository';
import { ProductComponentRepository } from '../../../infrastructure/persistence/typeorm/repositories/product-component.repository';
import { StockMove, StockMoveType } from '../../../domain/entities/stock-move.entity';
import { AssembleBundleDto } from './dto/assemble-bundle.dto';

@Injectable()
export class AssembleBundleUseCase {
  constructor(
    private readonly productRepo: ProductRepository,
    private readonly componentRepo: ProductComponentRepository,
    private readonly dataSource: DataSource,
  ) {}

  async execute(tenantId: string, userId: string, parentProductId: string, dto: AssembleBundleDto): Promise<{
    message: string;
    parent_product_id: string;
    bundles_assembled: number;
    components_deducted: {
      child_product_id: string;
      units_deducted: number;
    }[];
  }> {
    // 1. Validar que el producto padre exista y sea de tipo COMPOUND
    const parentProduct = await this.productRepo.findById(parentProductId, tenantId);
    if (!parentProduct) {
      throw new NotFoundException(`Producto con ID ${parentProductId} no encontrado.`);
    }

    if (parentProduct.product_type !== 'COMPOUND') {
      throw new BadRequestException(`El producto '${parentProduct.name}' no está catalogado como producto compuesto / bulto.`);
    }

    // 2. Obtener la receta/componentes
    const components = await this.componentRepo.findByParentId(parentProductId, tenantId);
    if (!components || components.length === 0) {
      throw new BadRequestException(`El producto '${parentProduct.name}' no tiene componentes configurados para armar.`);
    }

    // 3. Validar disponibilidad de stock de cada componente en el almacén
    for (const comp of components) {
      const requiredUnits = Number(comp.quantity) * dto.bundlesToAssemble;
      const availableChildStock = await this.productRepo.getStockForWarehouse(comp.child_product_id, dto.warehouseId, tenantId);
      if (availableChildStock < requiredUnits) {
        throw new BadRequestException(
          `Stock insuficiente de componente para armar el combo. Se requieren ${requiredUnits} unidades y solo hay ${availableChildStock} disponibles en el almacén.`
        );
      }
    }

    // 4. Ejecutar transacción ACID para asegurar atomicidad
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const deductedList: { child_product_id: string; units_deducted: number }[] = [];

      // 4.1 Deducción de cada producto componente del almacén
      for (const comp of components) {
        const unitsToDeduct = Number(comp.quantity) * dto.bundlesToAssemble;
        const childCost = Number(comp.unit_cost_at_definition || 0);

        const childDeductionMove = new StockMove({
          tenant_id: tenantId,
          product_id: comp.child_product_id,
          type: StockMoveType.BUNDLE_ASSEMBLY,
          quantity: -Math.abs(unitsToDeduct),
          cost_at_time: childCost,
          warehouse_location_id: dto.warehouseId,
          created_by_user_id: userId,
          justification: `Salida de unidades por armado de combo/bulto '${parentProduct.name}' (${dto.bundlesToAssemble} bulto(s))`,
        });
        await queryRunner.manager.save(childDeductionMove);

        deductedList.push({
          child_product_id: comp.child_product_id,
          units_deducted: unitsToDeduct,
        });
      }

      // 4.2 Entrada física del producto compuesto (bulto armado) al almacén
      const parentCost = Number(parentProduct.cost_usd || 0);
      const parentAdditionMove = new StockMove({
        tenant_id: tenantId,
        product_id: parentProductId,
        type: StockMoveType.BUNDLE_ASSEMBLY,
        quantity: Math.abs(dto.bundlesToAssemble),
        cost_at_time: parentCost,
        warehouse_location_id: dto.warehouseId,
        created_by_user_id: userId,
        justification: dto.notes || `Armado y ensamblado de ${dto.bundlesToAssemble} bulto(s) en almacén`,
      });
      await queryRunner.manager.save(parentAdditionMove);

      await queryRunner.commitTransaction();

      return {
        message: `Se armaron exitosamente ${dto.bundlesToAssemble} bulto(s) de '${parentProduct.name}'.`,
        parent_product_id: parentProductId,
        bundles_assembled: dto.bundlesToAssemble,
        components_deducted: deductedList,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }
}
