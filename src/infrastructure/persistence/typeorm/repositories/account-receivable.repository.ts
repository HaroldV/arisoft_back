import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import { AccountReceivable } from '../../../../domain/entities/account-receivable.entity';
import { Sale } from '../../../../domain/entities/sale.entity';
import { SaleItem } from '../../../../domain/entities/sale-item.entity';
import { Product } from '../../../../domain/entities/product.entity';
import { CommercialDocument } from '../../../../domain/entities/commercial-document.entity';
import { CommercialDocumentItem } from '../../../../domain/entities/commercial-document-item.entity';
import { AccountStatusEnum, FINANCIAL_CONSTANTS } from '../../../../domain/constants/domain.constants';

export interface ReceivableDetailLineItem {
  id: string;
  product_id: string | null;
  product_name: string;
  sku: string | null;
  quantity: number;
  unit_price_usd: number;
  tax_usd: number;
  net_total: number;
}

export interface ReceivableDetailItemsResult {
  account_id: string;
  source_type: 'SALE' | 'COMMERCIAL_DOCUMENT' | 'MANUAL';
  reference_document_id: string | null;
  reference_document_number: string | null;
  items: ReceivableDetailLineItem[];
}

@Injectable()
export class AccountReceivableRepository {
  constructor(
    @InjectRepository(AccountReceivable)
    private readonly repository: Repository<AccountReceivable>,
  ) {}

  async save(account: Partial<AccountReceivable>): Promise<AccountReceivable> {
    return this.repository.save(account);
  }

  async saveMany(accounts: Partial<AccountReceivable>[]): Promise<AccountReceivable[]> {
    return this.repository.save(accounts);
  }

  async findById(id: string): Promise<AccountReceivable | null> {
    return this.repository.findOne({
      where: { id },
      relations: ['payments'],
    });
  }

  async findAccountWithPayments(id: string, tenantId: string): Promise<AccountReceivable | null> {
    return this.repository.findOne({
      where: { id, tenant_id: tenantId },
      relations: ['payments'],
    });
  }

  async findAccountsByTenant(tenantId: string, search?: string): Promise<AccountReceivable[]> {
    const qb = this.repository.createQueryBuilder('acc')
      .leftJoinAndSelect('acc.payments', 'payments')
      .where('acc.tenant_id = :tenantId', { tenantId })
      .orderBy('acc.created_at', 'DESC');

    if (search) {
      qb.andWhere('(LOWER(acc.client_name) LIKE :search OR LOWER(acc.notes) LIKE :search)', {
        search: `%${search.toLowerCase()}%`,
      });
    }

    return qb.getMany();
  }

  async calculateSummaryKPIs(tenantId: string): Promise<{
    total_previous_balance: number;
    total_period_amount: number;
    total_paid: number;
    total_balance_due: number;
  }> {
    const result = await this.repository.createQueryBuilder('acc')
      .select('SUM(acc.previous_balance)', 'total_previous_balance')
      .addSelect('SUM(acc.period_amount)', 'total_period_amount')
      .addSelect('SUM(acc.total_paid)', 'total_paid')
      .addSelect('SUM(acc.balance_due)', 'total_balance_due')
      .where('acc.tenant_id = :tenantId', { tenantId })
      .getRawOne();

    return {
      total_previous_balance: parseFloat(result?.total_previous_balance || FINANCIAL_CONSTANTS.ZERO_STRING_FALLBACK),
      total_period_amount: parseFloat(result?.total_period_amount || FINANCIAL_CONSTANTS.ZERO_STRING_FALLBACK),
      total_paid: parseFloat(result?.total_paid || FINANCIAL_CONSTANTS.ZERO_STRING_FALLBACK),
      total_balance_due: parseFloat(result?.total_balance_due || FINANCIAL_CONSTANTS.ZERO_STRING_FALLBACK),
    };
  }

  async getPendingSummary(tenantId: string): Promise<{ count: number; total_balance_due: number }> {
    const result = await this.repository.createQueryBuilder('acc')
      .select('COUNT(acc.id)', 'count')
      .addSelect('SUM(acc.balance_due)', 'total_balance_due')
      .where('acc.tenant_id = :tenantId', { tenantId })
      .andWhere('acc.status != :paidStatus', { paidStatus: AccountStatusEnum.PAID })
      .andWhere('acc.balance_due > :minBalance', { minBalance: FINANCIAL_CONSTANTS.MIN_BALANCE_THRESHOLD })
      .getRawOne();

    return {
      count: parseInt(result?.count || FINANCIAL_CONSTANTS.ZERO_STRING_FALLBACK, 10),
      total_balance_due: parseFloat(result?.total_balance_due || FINANCIAL_CONSTANTS.ZERO_STRING_FALLBACK),
    };
  }

  private extractCandidateDocumentNumbers(refDocNumber: string | null, notes?: string | null): string[] {
    const candidates: string[] = [];
    if (refDocNumber && refDocNumber.trim()) {
      candidates.push(refDocNumber.trim());
    }
    if (notes) {
      const regex = /#?((?:NDE|FACT|FAC|PED|COT|ORD|NE)-[A-Z0-9-]+)/gi;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(notes)) !== null) {
        const cleaned = match[1].replace(/[.,;:)]+$/, '').trim();
        if (cleaned && !candidates.includes(cleaned)) {
          candidates.push(cleaned);
        }
      }
    }
    return candidates;
  }

  async findReceivableDetailItems(accountId: string, tenantId: string): Promise<ReceivableDetailItemsResult | null> {
    const account = await this.repository.findOne({
      where: { id: accountId, tenant_id: tenantId },
    });

    if (!account) {
      return null;
    }

    const manager = this.repository.manager;
    const refDocId = account.reference_document_id || null;
    const refDocNumber = account.reference_document_number || null;
    const candidateNumbers = this.extractCandidateDocumentNumbers(refDocNumber, account.notes);

    // 1. Try resolving items from POS Sale (by reference_document_id, reference_document_number, or extracted from notes)
    let matchedSale: Sale | null = null;
    if (refDocId && isUUID(refDocId)) {
      matchedSale = await manager.findOne(Sale, {
        where: { id: refDocId, tenant_id: tenantId },
      });
    }
    if (!matchedSale) {
      for (const docNum of candidateNumbers) {
        matchedSale = await manager.findOne(Sale, {
          where: { invoice_number: docNum, tenant_id: tenantId },
        });
        if (matchedSale) break;
      }
    }

    if (matchedSale) {
      const rawSaleItems = await manager
        .createQueryBuilder(SaleItem, 'item')
        .leftJoin(Product, 'product', 'product.id = item.product_id')
        .select([
          'item.id AS id',
          'item.product_id AS product_id',
          'item.quantity AS quantity',
          'item.price_at_time_usd AS price_at_time_usd',
          'product.name AS product_name',
          'product.sku AS product_sku',
        ])
        .where('item.sale_id = :saleId', { saleId: matchedSale.id })
        .getRawMany();

      if (rawSaleItems.length > 0) {
        return {
          account_id: account.id,
          source_type: 'SALE',
          reference_document_id: matchedSale.id,
          reference_document_number: matchedSale.invoice_number || refDocNumber,
          items: rawSaleItems.map((row) => {
            const qty = Number(row.quantity || 0);
            const unitPrice = Number(row.price_at_time_usd || 0);
            return {
              id: row.id,
              product_id: row.product_id || null,
              product_name: row.product_name || 'Producto',
              sku: row.product_sku || null,
              quantity: qty,
              unit_price_usd: unitPrice,
              tax_usd: 0,
              net_total: Number((qty * unitPrice).toFixed(2)),
            };
          }),
        };
      }
    }

    // 2. Fallback: resolve items from CommercialDocument (e.g., Nota de Entrega / Pedido — by ID, ref number, or extracted from notes)
    let matchedDoc: CommercialDocument | null = null;
    if (refDocId && isUUID(refDocId)) {
      matchedDoc = await manager.findOne(CommercialDocument, {
        where: { id: refDocId, tenant_id: tenantId },
      });
    }
    if (!matchedDoc) {
      for (const docNum of candidateNumbers) {
        matchedDoc = await manager.findOne(CommercialDocument, {
          where: { document_number: docNum, tenant_id: tenantId },
        });
        if (matchedDoc) break;
      }
    }

    if (matchedDoc) {
      const docItems = await manager
        .createQueryBuilder(CommercialDocumentItem, 'item')
        .where('item.document_id = :docId', { docId: matchedDoc.id })
        .getMany();

      if (docItems.length > 0) {
        return {
          account_id: account.id,
          source_type: 'COMMERCIAL_DOCUMENT',
          reference_document_id: matchedDoc.id,
          reference_document_number: matchedDoc.document_number || refDocNumber,
          items: docItems.map((item) => {
            const qty = Number(item.quantity || 0);
            const unitPrice = Number(item.unit_price_usd || 0);
            const taxUsd = Number(item.tax_usd || 0);
            const netTotal = item.total_usd !== undefined && item.total_usd !== null
              ? Number(item.total_usd)
              : Number((qty * unitPrice + taxUsd).toFixed(2));
            return {
              id: item.id,
              product_id: item.product_id || null,
              product_name: item.product_name || 'Producto',
              sku: item.sku || null,
              quantity: qty,
              unit_price_usd: unitPrice,
              tax_usd: taxUsd,
              net_total: netTotal,
            };
          }),
        };
      }
    }

    return {
      account_id: account.id,
      source_type: 'MANUAL',
      reference_document_id: refDocId,
      reference_document_number: refDocNumber,
      items: [],
    };
  }

  async delete(id: string): Promise<void> {
    await this.repository.delete(id);
  }
}
