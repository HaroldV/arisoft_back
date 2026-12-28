import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Sale } from '../../../domain/entities/sale.entity';
import { SaleItem } from '../../../domain/entities/sale-item.entity';
import { StockMove, StockMoveType } from '../../../domain/entities/stock-move.entity';
import { SalePayment } from '../../../domain/entities/sale-payment.entity';
import { SaleRepository } from '../../../infrastructure/persistence/typeorm/repositories/sale.repository';
import { ProductRepository } from '../../../infrastructure/persistence/typeorm/repositories/product.repository';
import { StockMoveRepository } from '../../../infrastructure/persistence/typeorm/repositories/stock-move.repository';
import { TenantRepository } from '../../../infrastructure/persistence/typeorm/repositories/tenant.repository';
import { TenantFiscalRangeRepository } from '../../../infrastructure/persistence/typeorm/repositories/tenant-fiscal-range.repository';
import { CashShiftRepository } from '../../../infrastructure/persistence/typeorm/repositories/cash-shift.repository';
import { FiscalDocType } from '../../../domain/entities/tenant-fiscal-range.entity';
import { UserRole } from '../../../domain/entities/user.entity';
import {
  BACKEND_SYSTEM_CONSTANTS,
  PosDocumentTypeEnum,
  DeliveryTypeEnum,
  DELIVERY_TYPE_LABELS,
  PaymentTermEnum,
  SaleStatusEnum,
  AccountStatusEnum,
  FINANCIAL_CONSTANTS,
} from '../../../domain/constants/domain.constants';
import { CreateSaleDto } from './create-sale.dto';

import { BankAccount } from '../../../domain/entities/bank-account.entity';
import { BankMovement } from '../../../domain/entities/bank-movement.entity';
import { CommercialDocument, CommercialDocumentType, DocumentStatus } from '../../../domain/entities/commercial-document.entity';
import { CommercialDocumentItem } from '../../../domain/entities/commercial-document-item.entity';
import { Client } from '../../../domain/entities/client.entity';
import { ProductComponent } from '../../../domain/entities/product-component.entity';
import { AccountReceivable } from '../../../domain/entities/account-receivable.entity';
import { AccountPayment, PaymentMethod } from '../../../domain/entities/account-payment.entity';

@Injectable()
export class CreateSaleUseCase {
  constructor(
    private readonly saleRepo: SaleRepository,
    private readonly productRepo: ProductRepository,
    private readonly stockMoveRepo: StockMoveRepository,
    private readonly tenantRepo: TenantRepository,
    private readonly tenantFiscalRangeRepo: TenantFiscalRangeRepository,
    private readonly cashShiftRepo: CashShiftRepository,
    private readonly dataSource: DataSource,
  ) {}

  private resolveAccountPaymentMethod(paymentMethod: string, currency: string): PaymentMethod {
    const methodUpper = (paymentMethod || '').toUpperCase();
    const isVes = (currency || '').toUpperCase() === 'VES' || methodUpper.includes('BS') || methodUpper.includes('VES');
    const isCash = methodUpper.includes('CASH') || methodUpper.includes('EFECTIVO');

    if (isVes) {
      return isCash ? PaymentMethod.CASH_BS : PaymentMethod.DEBIT_BS;
    }
    return isCash ? PaymentMethod.CASH_USD : PaymentMethod.TRANSFER_USD;
  }

  private resolveCreditConfiguration(dto: CreateSaleDto): {
    isCreditSale: boolean;
    paymentTerm: string;
    creditDays: number;
    dueDate: string | null;
  } {
    const normalizedTerm = (dto.paymentTerm || PaymentTermEnum.CONTADO).trim().toUpperCase();
    const termDaysMatch = normalizedTerm.match(/^CREDITO_(\d+)$/);
    const daysFromTerm = termDaysMatch ? Number(termDaysMatch[1]) : 0;
    const explicitDays = dto.creditDays !== undefined && dto.creditDays !== null ? Math.floor(Number(dto.creditDays)) : 0;
    const isCreditSale = explicitDays > 0 || (normalizedTerm !== '' && normalizedTerm !== PaymentTermEnum.CONTADO);

    if (!isCreditSale) {
      return {
        isCreditSale: false,
        paymentTerm: PaymentTermEnum.CONTADO,
        creditDays: 0,
        dueDate: null,
      };
    }

    const resolvedDays = explicitDays > 0 ? explicitDays : daysFromTerm;
    if (resolvedDays < 1 || resolvedDays > 365) {
      throw new BadRequestException('Debes indicar entre 1 y 365 días de crédito para registrar una venta a crédito.');
    }

    if (!dto.clientId) {
      throw new BadRequestException('Las ventas a crédito requieren un cliente registrado para generar la Cuenta por Cobrar.');
    }

    const due = new Date();
    due.setDate(due.getDate() + resolvedDays);
    const dueDateStr = due.toISOString().split('T')[0];

    return {
      isCreditSale: true,
      paymentTerm: `CREDITO_${resolvedDays}`,
      creditDays: resolvedDays,
      dueDate: dueDateStr,
    };
  }

  async execute(tenantId: string, user: { id: string; role?: string; permissions?: string[] }, dto: CreateSaleDto) {
    // 0. Validate active cashier shift (only enforced for CASHIER role)
    const activeShift = await this.cashShiftRepo.findActiveShift(user.id);
    if (user.role === UserRole.CASHIER && !activeShift) {
      throw new BadRequestException('Debes tener un turno de caja activo abierto para realizar una venta.');
    }

    // 0.1 Resolve and validate credit term configuration (fail-fast)
    const creditConfig = this.resolveCreditConfiguration(dto);

    // Validate discount authorization
    if (dto.discountPercent && dto.discountPercent > 0) {
      if (user.role !== UserRole.OWNER && !user.permissions?.includes('pos:discount')) {
        throw new BadRequestException('No tienes permiso para aplicar descuentos en las ventas');
      }
    }

    const userId = user.id;
    // 1. Load tenant settings
    const tenant = await this.tenantRepo.findById(tenantId);
    if (!tenant) {
      throw new NotFoundException(BACKEND_SYSTEM_CONSTANTS.MESSAGES.TENANT_NOT_FOUND);
    }

    const allowNegativeStock =
      tenant.settings?.allow_negative_stock === true ||
      tenant.settings?.allowNegativeStock === true;

    // 2. Validate all products exist
    const productIds = dto.items.map(i => i.productId);
    const uniqueProductIds = Array.from(new Set(productIds));
    const products = await this.productRepo.findByIds(uniqueProductIds);

    if (products.length !== uniqueProductIds.length) {
      const foundIds = new Set(products.map(p => p.id));
      const missingIds = uniqueProductIds.filter(id => !foundIds.has(id));
      throw new NotFoundException(BACKEND_SYSTEM_CONSTANTS.MESSAGES.PRODUCTS_NOT_FOUND(missingIds.join(', ')));
    }

    // Map products for easy access
    const productMap = new Map(products.map(p => [p.id, p]));

    // 2.1 Identificar productos compuestos y cargar sus componentes para validar y descontar inventario de los hijos
    const compoundProductIds = products
      .filter(p => (p.product_type || '').toUpperCase() === 'COMPOUND')
      .map(p => p.id);

    const componentsByParent = new Map<string, ProductComponent[]>();
    const childProductIdsToFetch = new Set<string>();

    if (compoundProductIds.length > 0) {
      const components = await this.dataSource
        .getRepository(ProductComponent)
        .createQueryBuilder('pc')
        .leftJoinAndSelect('pc.child_product', 'child_product')
        .where('pc.tenant_id = :tenantId', { tenantId })
        .andWhere('pc.parent_product_id IN (:...compoundProductIds)', { compoundProductIds })
        .getMany();

      for (const comp of components) {
        if (!componentsByParent.has(comp.parent_product_id)) {
          componentsByParent.set(comp.parent_product_id, []);
        }
        componentsByParent.get(comp.parent_product_id)!.push(comp);
        childProductIdsToFetch.add(comp.child_product_id);
      }
    }

    // 3. Fetch current stocks (de productos simples y de componentes hijos)
    const allProductIdsToStockCheck = Array.from(new Set([...uniqueProductIds, ...childProductIdsToFetch]));
    const stockMap = await this.stockMoveRepo.getCurrentStocks(allProductIdsToStockCheck);

    // 4. Validate stock policies
    const itemStockRemanents = new Map<string, number>();
    const childDeductionStockMap = new Map<string, number>(stockMap);
    let requiresJustification = false;

    for (const item of dto.items) {
      const prod = productMap.get(item.productId)!;
      const isCompound = (prod.product_type || '').toUpperCase() === 'COMPOUND';

      if (isCompound) {
        // En productos compuestos bajo Modelo 1 (Receta Dinámica):
        // 1. Si existen unidades del combo pre-ensambladas físicamente en el almacén, se descuentan primero.
        // 2. Si no hay bultos ensamblados (o son insuficientes), las unidades restantes se satisfacen
        //    descontando directamente de los componentes de la receta en tiempo real.
        const currentBundleStock = Math.max(0, childDeductionStockMap.get(item.productId) || 0);
        const physicalToUse = Math.min(currentBundleStock, item.quantity);
        const dynamicToAssemble = item.quantity - physicalToUse;

        // Actualizar remanente físico del combo
        const bundleRemanent = currentBundleStock - physicalToUse;
        childDeductionStockMap.set(item.productId, bundleRemanent);
        itemStockRemanents.set(item.productId, bundleRemanent);

        // Si se requiere ensamblaje dinámico, validar disponibilidad de cada componente hijo
        if (dynamicToAssemble > 0) {
          const comps = componentsByParent.get(item.productId) || [];
          if (comps.length === 0 && physicalToUse < item.quantity) {
            // No tiene receta configurada ni stock físico suficiente
            if (!allowNegativeStock) {
              throw new BadRequestException(
                BACKEND_SYSTEM_CONSTANTS.MESSAGES.INSUFFICIENT_STOCK(prod.name, currentBundleStock, item.quantity),
              );
            }
            requiresJustification = true;
          }

          for (const comp of comps) {
            const requiredChildUnits = Number(comp.quantity) * dynamicToAssemble;
            const currentChildStock = childDeductionStockMap.get(comp.child_product_id) || 0;
            const childRemanent = currentChildStock - requiredChildUnits;
            childDeductionStockMap.set(comp.child_product_id, childRemanent);
            itemStockRemanents.set(comp.child_product_id, childRemanent);

            if (childRemanent < 0) {
              if (!allowNegativeStock) {
                const childName = comp.child_product?.name || comp.child_product_id;
                throw new BadRequestException(
                  BACKEND_SYSTEM_CONSTANTS.MESSAGES.INSUFFICIENT_COMPOUND_COMPONENT_STOCK(
                    prod.name,
                    childName,
                    currentChildStock,
                    requiredChildUnits,
                  ),
                );
              }
              requiresJustification = true;
            }
          }
        }
      } else {
        const currentStock = childDeductionStockMap.get(item.productId) || 0;
        const remanent = currentStock - item.quantity;
        childDeductionStockMap.set(item.productId, remanent);
        itemStockRemanents.set(item.productId, remanent);

        if (remanent < 0) {
          if (!allowNegativeStock) {
            const productName = prod?.name || item.productId;
            throw new BadRequestException(
              BACKEND_SYSTEM_CONSTANTS.MESSAGES.INSUFFICIENT_STOCK(productName, currentStock, item.quantity),
            );
          }
          requiresJustification = true;
        }
      }
    }

    if (requiresJustification && !dto.negativeStockJustification?.trim()) {
      throw new BadRequestException(
        'Venta causa stock negativo. negativeStockJustification es obligatoria.',
      );
    }

    // 4.1 Validate payment lines references & sender requirements
    if (dto.payments && dto.payments.length > 0) {
      for (let i = 0; i < dto.payments.length; i++) {
        const p = dto.payments[i];
        const methodUpper = (p.paymentMethod || '').toUpperCase();
        const isZelleOrBinance = methodUpper.includes('ZELLE') || methodUpper.includes('BINANCE');
        const isCash = methodUpper.includes('CASH') || methodUpper.includes('EFECTIVO');

        if (isZelleOrBinance) {
          if (!p.senderIdentifier?.trim()) {
            throw new BadRequestException(`El pago #${i + 1} (${p.paymentMethod}) requiere el correo, alias o ID del emisor.`);
          }
          if (!p.transactionReference?.trim()) {
            throw new BadRequestException(`El pago #${i + 1} (${p.paymentMethod}) requiere el número de confirmación o referencia.`);
          }
        } else if (!isCash) {
          const ref = p.lastFourDigits?.trim() || p.transactionReference?.trim() || '';
          if (ref.length < 4) {
            throw new BadRequestException(`El pago #${i + 1} (${p.paymentMethod}) requiere al menos los 4 últimos dígitos de la referencia.`);
          }
        }
      }
    }

    // 5. Run atomic transaction
    return this.dataSource.transaction(async (manager) => {
      // Calculate total amount
      let subtotalUsd = 0;
      let taxAmountUsd = 0;
      const shouldApplyTax = dto.applyTax === true; // Only apply if explicitly requested in DTO
      const isDeliveryNote = dto.documentType === PosDocumentTypeEnum.DELIVERY_NOTE;

      for (const item of dto.items) {
        const prod = productMap.get(item.productId)!;
        const lineTotal = item.quantity * prod.price_usd;
        subtotalUsd += lineTotal;

        if (shouldApplyTax) {
          const itemTaxRate = prod.tax_rate !== undefined ? Number(prod.tax_rate) : 16;
          const discountMultiplier = dto.discountPercent && dto.discountPercent > 0 ? (1 - dto.discountPercent / 100) : 1;
          taxAmountUsd += (lineTotal * discountMultiplier) * (itemTaxRate / 100);
        }
      }

      let discountedSubtotalUsd = subtotalUsd;
      if (dto.discountPercent && dto.discountPercent > 0) {
        discountedSubtotalUsd = subtotalUsd * (1 - dto.discountPercent / 100);
      }

      const totalAmountUsd = Number((discountedSubtotalUsd + taxAmountUsd).toFixed(2));
      const exchangeRate = dto.exchangeRateApplied || 1.0;

      // Resolve document numbers:
      // If DELIVERY_NOTE, generate internal note sequence without consuming fiscal range.
      let invoiceNumber: string;
      let controlNumber: string | null = null;

      if (isDeliveryNote) {
        const year = new Date().getFullYear();
        // Count previous delivery notes for this tenant
        const totalSales = await manager.count(Sale, {
          where: { tenant_id: tenantId },
        });
        const seq = String(totalSales + 1).padStart(6, '0');
        invoiceNumber = `NDE-${year}-${seq}`;
      } else {
        // Resolve next fiscal and control numbers inside transaction block
        const numbers = await this.tenantFiscalRangeRepo.getNextRangeNumbers(FiscalDocType.INVOICE, manager);
        invoiceNumber = numbers.documentNumber;
        controlNumber = numbers.controlNumber;
      }

      // Determine branch and warehouse from active shift or user
      const branchId = activeShift?.branch_id || undefined;
      const warehouseLocationId = activeShift?.branch?.default_warehouse_id || undefined;

      // Resolve client if provided (mandatory for credit sales)
      let resolvedClient: Client | null = null;
      if (dto.clientId) {
        resolvedClient = await manager.findOne(Client, {
          where: { id: dto.clientId, tenant_id: tenantId },
        });
        if (creditConfig.isCreditSale && !resolvedClient) {
          throw new NotFoundException('El cliente seleccionado para la venta a crédito no existe.');
        }
      }

      // Compute initial paid USD from any provided payment lines (supports 100% credit or partial down payment)
      const initialPaidUsd = (dto.payments && dto.payments.length > 0)
        ? Number(
            dto.payments
              .reduce((sum, payment) => {
                const amtUsd = payment.currency === 'USD'
                  ? Number(payment.amountOriginal || 0)
                  : Number((Number(payment.amountOriginal || 0) / exchangeRate).toFixed(2));
                return sum + amtUsd;
              }, 0)
              .toFixed(2),
          )
        : 0;

      const creditBalanceDue = creditConfig.isCreditSale
        ? Math.max(0, Number((totalAmountUsd - initialPaidUsd).toFixed(2)))
        : 0;

      if (creditConfig.isCreditSale && creditBalanceDue <= FINANCIAL_CONSTANTS.MIN_BALANCE_THRESHOLD) {
        throw new BadRequestException(
          'El abono inicial cubre o supera el total de la venta. Para registrar una venta a crédito debe quedar un saldo pendiente para Cuenta por Cobrar (CxC), o selecciona condición de Contado.',
        );
      }

      const saleStatus = creditConfig.isCreditSale
        ? SaleStatusEnum.CREDIT
        : SaleStatusEnum.PAID;

      const effectiveHeaderPaymentMethod = (dto.payments && dto.payments.length > 0)
        ? dto.payments[0].paymentMethod
        : (creditConfig.isCreditSale ? creditConfig.paymentTerm : (dto.paymentMethod || null));

      // Save sale header
      const sale = await manager.save(Sale, new Sale({
        tenant_id: tenantId,
        user_id: userId,
        total_amount_usd: totalAmountUsd,
        exchange_rate_applied: exchangeRate,
        status: saleStatus,
        client_id: dto.clientId || null,
        invoice_number: invoiceNumber,
        control_number: controlNumber,
        payment_method: effectiveHeaderPaymentMethod,
        payment_term: creditConfig.paymentTerm,
        credit_days: creditConfig.creditDays,
        due_date: creditConfig.dueDate,
        shift_id: activeShift?.id || null,
        branch_id: branchId || null,
      }));

      // Save split payments & update Treasury
      if (dto.payments && dto.payments.length > 0) {
        for (const payment of dto.payments) {
          const amtUsd = payment.currency === 'USD'
            ? payment.amountOriginal
            : Number((payment.amountOriginal / exchangeRate).toFixed(2));

          const savedPayment = await manager.save(SalePayment, new SalePayment({
            tenant_id: tenantId,
            sale_id: sale.id,
            payment_method: payment.paymentMethod,
            amount_original: payment.amountOriginal,
            currency: payment.currency,
            exchange_rate_applied: exchangeRate,
            amount_usd: amtUsd,
            transaction_reference: payment.transactionReference || null,
            bank_account_id: payment.bankAccountId || undefined,
            last_four_digits: payment.lastFourDigits || undefined,
            sender_identifier: payment.senderIdentifier || undefined,
          }));

          // If payment is linked to a registered bank account, adjust balance & create BankMovement
          if (payment.bankAccountId) {
            const bankAccount = await manager.findOne(BankAccount, {
              where: { id: payment.bankAccountId, tenant_id: tenantId, is_active: true },
            });
            if (bankAccount) {
              bankAccount.current_balance = Number(bankAccount.current_balance) + Number(payment.amountOriginal);
              await manager.save(BankAccount, bankAccount);

              const ref = payment.transactionReference || payment.lastFourDigits || `SALE-${sale.invoice_number || sale.id.slice(0, 8)}`;
              const senderDesc = payment.senderIdentifier ? ` (Emisor: ${payment.senderIdentifier})` : '';

              await manager.save(BankMovement, new BankMovement({
                tenant_id: tenantId,
                account_id: bankAccount.id,
                type: 'DEPOSIT',
                amount: Number(payment.amountOriginal),
                reference: ref,
                description: `Cobro Venta Factura #${sale.invoice_number || 'S/N'}${senderDesc}`,
                created_by_user_id: userId,
                sale_payment_id: savedPayment.id,
              }));
            }
          }
        }
      } else if (!creditConfig.isCreditSale) {
        // Fallback for backward compatibility/single cash payment (never used for credit sales with $0 down payment)
        const defaultMethod = dto.paymentMethod || 'CASH_USD';
        const defaultCurrency = defaultMethod.endsWith('VES') ? 'VES' : 'USD';
        const defaultAmtOrig = defaultCurrency === 'USD'
          ? totalAmountUsd
          : Number((totalAmountUsd * exchangeRate).toFixed(2));

        await manager.save(SalePayment, new SalePayment({
          tenant_id: tenantId,
          sale_id: sale.id,
          payment_method: defaultMethod,
          amount_original: defaultAmtOrig,
          currency: defaultCurrency,
          exchange_rate_applied: exchangeRate,
          amount_usd: totalAmountUsd,
        }));
      }

      // Save change if given
      if (dto.change) {
        const changeAmtUsd = dto.change.currency === 'USD'
          ? dto.change.amountOriginal
          : Number((dto.change.amountOriginal / exchangeRate).toFixed(2));

        await manager.save(SalePayment, new SalePayment({
          tenant_id: tenantId,
          sale_id: sale.id,
          payment_method: 'CHANGE_' + dto.change.currency,
          amount_original: -dto.change.amountOriginal,
          currency: dto.change.currency,
          exchange_rate_applied: exchangeRate,
          amount_usd: -changeAmtUsd,
        }));
      }

      // Process items and stock movements
      for (const item of dto.items) {
        const prod = productMap.get(item.productId)!;
        const isCompound = (prod.product_type || '').toUpperCase() === 'COMPOUND';

        // Save sale item line (siempre registra el producto comercial vendido)
        await manager.save(SaleItem, new SaleItem({
          sale_id: sale.id,
          product_id: item.productId,
          quantity: item.quantity,
          price_at_time_usd: prod.price_usd,
        }));

        if (isCompound) {
          // Modelo 1: Si había bultos físicos pre-armados, se descuenta esa parte del producto compuesto
          const currentPhys = Math.max(0, stockMap.get(item.productId) || 0);
          const physicalToUse = Math.min(currentPhys, item.quantity);
          const dynamicToAssemble = item.quantity - physicalToUse;

          if (physicalToUse > 0) {
            await manager.save(StockMove, new StockMove({
              tenant_id: tenantId,
              product_id: item.productId,
              type: StockMoveType.SALE,
              quantity: -physicalToUse,
              cost_at_time: prod.cost_usd,
              source_type: 'SALE',
              source_id: sale.id,
              warehouse_location_id: warehouseLocationId || null,
              justification: undefined,
              created_by_user_id: userId,
            }));
          }

          // Para la porción vendida bajo demanda por receta, se descuentan directamente los componentes hijos
          if (dynamicToAssemble > 0) {
            const comps = componentsByParent.get(item.productId) || [];
            for (const comp of comps) {
              const unitsToDeduct = Number(comp.quantity) * dynamicToAssemble;
              const childRemanent = itemStockRemanents.get(comp.child_product_id) ?? 0;
              const justification = childRemanent < 0 ? dto.negativeStockJustification?.trim() : undefined;
              const childCost = Number(comp.unit_cost_at_definition || (comp as any).child_product?.cost_usd || 0);

              await manager.save(StockMove, new StockMove({
                tenant_id: tenantId,
                product_id: comp.child_product_id,
                type: StockMoveType.SALE,
                quantity: -unitsToDeduct,
                cost_at_time: childCost,
                source_type: 'SALE',
                source_id: sale.id,
                warehouse_location_id: warehouseLocationId || null,
                justification: justification || `Consumo por venta de combo '${prod.name}' (${dynamicToAssemble} un)`,
                created_by_user_id: userId,
              }));
            }
          }
        } else {
          // Producto simple estándar
          const finalRemanent = itemStockRemanents.get(item.productId)!;
          const justification = finalRemanent < 0 ? dto.negativeStockJustification?.trim() : undefined;

          await manager.save(StockMove, new StockMove({
            tenant_id: tenantId,
            product_id: item.productId,
            type: StockMoveType.SALE,
            quantity: -item.quantity, // Negative for egress
            cost_at_time: prod.cost_usd, // Egress registers at cost_usd
            source_type: 'SALE',
            source_id: sale.id,
            warehouse_location_id: warehouseLocationId || null,
            justification: justification || null,
            created_by_user_id: userId,
          }));
        }
      }

      // If document type is DELIVERY_NOTE, record it in CommercialDocument so it reflects in Notas de Entrega
      if (isDeliveryNote) {
        let clientName = 'Cliente de Mostrador (POS)';
        let clientTaxId: string | undefined = undefined;

        if (dto.clientId) {
          const client = await manager.findOne(Client, {
            where: { id: dto.clientId, tenant_id: tenantId },
          });
          if (client) {
            clientName = client.name;
            clientTaxId = client.tax_id;
          }
        }

        const deliveryType = dto.deliveryType || DeliveryTypeEnum.STORE_PICKUP;
        const baseDeliveryLabel = DELIVERY_TYPE_LABELS[deliveryType] || DELIVERY_TYPE_LABELS[DeliveryTypeEnum.STORE_PICKUP];
        const deliveryLabel = deliveryType === DeliveryTypeEnum.FREIGHT
          ? `${baseDeliveryLabel}${dto.freightDestination ? ` (Destino: ${dto.freightDestination})` : ''}`
          : baseDeliveryLabel;

        const carrierName = deliveryType === DeliveryTypeEnum.FREIGHT
          ? (dto.freightDestination ? `Flete - ${dto.freightDestination}` : 'Flete Externo')
          : baseDeliveryLabel;

        const vehiclePlate = deliveryType === DeliveryTypeEnum.STORE_PICKUP ? 'N/A' : (deliveryType === DeliveryTypeEnum.STORE_DELIVERY ? 'TIENDA' : 'FLETE');
        const driverName = deliveryType === DeliveryTypeEnum.STORE_PICKUP ? clientName : (deliveryType === DeliveryTypeEnum.STORE_DELIVERY ? 'Personal Tienda' : 'Transporte Flete');

        const rawPaymentMethods = dto.payments && dto.payments.length > 0
          ? dto.payments.map((p) => p.paymentMethod).filter(Boolean).join(', ')
          : (dto.paymentMethod || 'CASH_USD');
        const effectivePaymentMethod = rawPaymentMethods.slice(0, 250);

        const totalVes = Number((totalAmountUsd * exchangeRate).toFixed(2));
        const commercialDoc = new CommercialDocument();
        Object.assign(commercialDoc, {
          tenant_id: tenantId,
          document_type: CommercialDocumentType.DELIVERY_NOTE,
          document_number: invoiceNumber,
          source_document_id: undefined,
          client_id: dto.clientId || undefined,
          client_name: clientName,
          client_tax_id: clientTaxId,
          status: DocumentStatus.DELIVERED,
          issue_date: new Date().toISOString().split('T')[0],
          delivery_date: new Date().toISOString().split('T')[0],
          payment_method: effectivePaymentMethod,
          subtotal_usd: subtotalUsd,
          tax_usd: Number(taxAmountUsd.toFixed(2)),
          total_usd: totalAmountUsd,
          exchange_rate: exchangeRate,
          total_bs: totalVes,
          carrier_name: carrierName,
          driver_name: driverName,
          vehicle_plate: vehiclePlate,
          notes: `Nota de entrega generada desde POS. Entrega: ${deliveryLabel}`,
          created_by_user_id: userId,
        });

        const savedDoc = await manager.save(CommercialDocument, commercialDoc);

        for (const item of dto.items) {
          const prod = productMap.get(item.productId)!;
          const lineTotal = Number((prod.price_usd * item.quantity).toFixed(2));
          const itemTaxRate = prod.tax_rate !== undefined ? Number(prod.tax_rate) : 16;
          const lineTax = shouldApplyTax ? Number(((lineTotal * itemTaxRate) / 100).toFixed(2)) : 0;
          const docItem = new CommercialDocumentItem();
          Object.assign(docItem, {
            document_id: savedDoc.id,
            product_id: item.productId,
            product_name: prod.name,
            sku: prod.sku || undefined,
            unit_price_usd: prod.price_usd,
            quantity: item.quantity,
            subtotal_usd: lineTotal,
            tax_usd: lineTax,
            total_usd: Number((lineTotal + lineTax).toFixed(2)),
          });
          await manager.save(CommercialDocumentItem, docItem);
        }
      }

      // If sale originates from a quotation (e.g. Ventas Comerciales), synchronize items and update quotation status
      if (dto.quotationId) {
        const quotation = await manager.findOne(CommercialDocument, {
          where: { id: dto.quotationId, tenant_id: tenantId },
        });

        if (quotation) {
          // 1. Remove previous items of the quotation
          await manager.delete(CommercialDocumentItem, { document_id: quotation.id });

          // 2. Insert new synchronized items matching the sale items
          const updatedQuotationItems: CommercialDocumentItem[] = [];
          for (const item of dto.items) {
            const prod = productMap.get(item.productId)!;
            const lineTotal = Number((prod.price_usd * item.quantity).toFixed(2));
            const itemTaxRate = prod.tax_rate !== undefined ? Number(prod.tax_rate) : 16;
            const lineTax = shouldApplyTax ? Number(((lineTotal * itemTaxRate) / 100).toFixed(2)) : 0;
            const docItem = new CommercialDocumentItem();
            Object.assign(docItem, {
              document_id: quotation.id,
              product_id: item.productId,
              product_name: prod.name,
              sku: prod.sku || undefined,
              unit_price_usd: prod.price_usd,
              quantity: item.quantity,
              subtotal_usd: lineTotal,
              tax_usd: lineTax,
              total_usd: Number((lineTotal + lineTax).toFixed(2)),
            });
            updatedQuotationItems.push(docItem);
          }
          await manager.save(CommercialDocumentItem, updatedQuotationItems);

          // 3. Update quotation status, totals and notes
          quotation.subtotal_usd = subtotalUsd;
          quotation.tax_usd = Number(taxAmountUsd.toFixed(2));
          quotation.total_usd = totalAmountUsd;
          quotation.total_bs = Number((totalAmountUsd * exchangeRate).toFixed(2));
          quotation.exchange_rate = exchangeRate;
          quotation.status = DocumentStatus.CONVERTED;
          quotation.notes = quotation.notes
            ? `${quotation.notes} | Facturada vía Venta Comercial (#${sale.invoice_number})`
            : `Facturada vía Venta Comercial (#${sale.invoice_number})`;

          await manager.save(CommercialDocument, quotation);
        }
      }

      // Automatic Account Receivable (CxC) creation for credit sales with remaining balance
      let accountReceivableId: string | null = null;
      if (creditConfig.isCreditSale && creditBalanceDue > FINANCIAL_CONSTANTS.MIN_BALANCE_THRESHOLD && resolvedClient) {
        const todayStr = new Date().toISOString().split('T')[0];
        const appliedInitialPaidUsd = Number(Math.min(totalAmountUsd, initialPaidUsd).toFixed(2));

        const receivable = new AccountReceivable();
        receivable.tenant_id = tenantId;
        receivable.client_id = resolvedClient.id;
        receivable.client_name = resolvedClient.name;
        receivable.reference_document_id = sale.id;
        receivable.reference_document_number = sale.invoice_number;
        receivable.reference_date = todayStr;
        receivable.credit_days = creditConfig.creditDays;
        receivable.due_date = creditConfig.dueDate;
        receivable.previous_balance = 0;
        receivable.period_amount = totalAmountUsd;
        receivable.total_paid = appliedInitialPaidUsd;
        receivable.balance_due = creditBalanceDue;
        receivable.status = appliedInitialPaidUsd > FINANCIAL_CONSTANTS.MIN_BALANCE_THRESHOLD
          ? AccountStatusEnum.PARTIAL
          : AccountStatusEnum.PENDING;
        receivable.notes = `Venta a Crédito (${creditConfig.creditDays} días) - Doc #${sale.invoice_number} - Vence: ${creditConfig.dueDate}`;
        receivable.created_by_user_id = userId;

        const savedReceivable = await manager.save(AccountReceivable, receivable);
        accountReceivableId = savedReceivable.id;

        if (dto.payments && dto.payments.length > 0) {
          for (const payment of dto.payments) {
            const amtUsd = payment.currency === 'USD'
              ? Number(payment.amountOriginal || 0)
              : Number((Number(payment.amountOriginal || 0) / exchangeRate).toFixed(2));
            const accPayment = new AccountPayment();
            accPayment.account_id = savedReceivable.id;
            accPayment.payment_method = this.resolveAccountPaymentMethod(payment.paymentMethod, payment.currency);
            accPayment.currency = (payment.currency || 'USD').slice(0, 5);
            accPayment.amount = Number(payment.amountOriginal || 0);
            accPayment.exchange_rate = exchangeRate;
            accPayment.amount_usd = amtUsd;
            accPayment.reference_number = (payment.transactionReference || payment.lastFourDigits || `ABONO-${sale.invoice_number}`).slice(0, 100);
            accPayment.created_by_user_id = userId;
            accPayment.paid_at = new Date();
            await manager.save(AccountPayment, accPayment);
          }
        }
      }

      return {
        message: 'Sale registered successfully',
        saleId: sale.id,
        invoiceNumber: sale.invoice_number,
        controlNumber: sale.control_number,
        totalAmountUsd,
        isCreditSale: creditConfig.isCreditSale,
        paymentTerm: creditConfig.paymentTerm,
        creditDays: creditConfig.creditDays,
        dueDate: creditConfig.dueDate,
        accountReceivableId,
      };
    });
  }
}
