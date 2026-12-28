import { AccountReceivableRepository } from '../repositories/account-receivable.repository';
import { Sale } from '../../../../domain/entities/sale.entity';
import { SaleItem } from '../../../../domain/entities/sale-item.entity';
import { CommercialDocument } from '../../../../domain/entities/commercial-document.entity';
import { CommercialDocumentItem } from '../../../../domain/entities/commercial-document-item.entity';

describe('AccountReceivableRepository.findReceivableDetailItems', () => {
  const tenantId = '69430cba-f5b2-4cf2-b7e3-721394c1765c';
  const accountId = 'f6937abf-a719-4e48-86eb-2c7135b845a0';
  const saleId = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';
  const docId = 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44';

  function buildRepo(mockRepoImpl: any) {
    return new AccountReceivableRepository(mockRepoImpl);
  }

  it('should return null when account does not belong to tenant', async () => {
    const mockTypeOrmRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      manager: {},
    };
    const repo = buildRepo(mockTypeOrmRepo);
    const result = await repo.findReceivableDetailItems(accountId, tenantId);
    expect(result).toBeNull();
  });

  it('should resolve sold items from Sale when reference_document_id matches a Sale', async () => {
    const mockQb = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        {
          id: 'item-1',
          product_id: 'prod-1',
          quantity: 2,
          price_at_time_usd: '12.50',
          product_name: 'Aceite de Motor 1L',
          product_sku: 'ACE-001',
        },
      ]),
    };

    const mockManager = {
      findOne: jest.fn().mockImplementation((entity) => {
        if (entity === Sale) {
          return Promise.resolve({ id: saleId, tenant_id: tenantId, invoice_number: 'FAC-00010' });
        }
        return Promise.resolve(null);
      }),
      createQueryBuilder: jest.fn().mockImplementation((entity) => {
        if (entity === SaleItem) return mockQb;
        throw new Error('Unexpected entity');
      }),
    };

    const mockTypeOrmRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: accountId,
        tenant_id: tenantId,
        reference_document_id: saleId,
        reference_document_number: 'FAC-00010',
      }),
      manager: mockManager,
    };

    const repo = buildRepo(mockTypeOrmRepo);
    const result = await repo.findReceivableDetailItems(accountId, tenantId);

    expect(result).not.toBeNull();
    expect(result?.source_type).toBe('SALE');
    expect(result?.reference_document_number).toBe('FAC-00010');
    expect(result?.items).toEqual([
      {
        id: 'item-1',
        product_id: 'prod-1',
        product_name: 'Aceite de Motor 1L',
        sku: 'ACE-001',
        quantity: 2,
        unit_price_usd: 12.5,
        tax_usd: 0,
        net_total: 25,
      },
    ]);
  });

  it('should fallback to CommercialDocument items when reference_document_id matches a Delivery Note', async () => {
    const mockDocItemQb = {
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          id: 'cdi-1',
          product_id: 'prod-2',
          product_name: 'Filtro de Aire',
          sku: 'FIL-002',
          quantity: 4,
          unit_price_usd: 5,
          tax_usd: 3.2,
          total_usd: 23.2,
        },
      ]),
    };

    const mockManager = {
      findOne: jest.fn().mockImplementation((entity) => {
        if (entity === Sale) return Promise.resolve(null);
        if (entity === CommercialDocument) {
          return Promise.resolve({ id: docId, tenant_id: tenantId, document_number: 'NDE-2026-00001' });
        }
        return Promise.resolve(null);
      }),
      createQueryBuilder: jest.fn().mockImplementation((entity) => {
        if (entity === CommercialDocumentItem) return mockDocItemQb;
        throw new Error('Unexpected entity');
      }),
    };

    const mockTypeOrmRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: accountId,
        tenant_id: tenantId,
        reference_document_id: docId,
        reference_document_number: 'NDE-2026-00001',
      }),
      manager: mockManager,
    };

    const repo = buildRepo(mockTypeOrmRepo);
    const result = await repo.findReceivableDetailItems(accountId, tenantId);

    expect(result?.source_type).toBe('COMMERCIAL_DOCUMENT');
    expect(result?.items).toHaveLength(1);
    expect(result?.items[0].product_name).toBe('Filtro de Aire');
    expect(result?.items[0].net_total).toBe(23.2);
  });

  it('should resolve CommercialDocument items from document number inside notes when reference_document_id and reference_document_number are null', async () => {
    const mockDocItemQb = {
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          id: 'cdi-24',
          product_id: 'prod-coca',
          product_name: 'Coca-Cola Sabor Original 2 Litros',
          sku: 'BEB-001',
          quantity: 1,
          unit_price_usd: 2.5,
          tax_usd: 0.4,
          total_usd: 2.9,
        },
      ]),
    };

    const mockManager = {
      findOne: jest.fn().mockImplementation((entity, opts) => {
        if (entity === Sale) return Promise.resolve(null);
        if (entity === CommercialDocument && opts?.where?.document_number === 'NDE-2026-0024') {
          return Promise.resolve({ id: docId, tenant_id: tenantId, document_number: 'NDE-2026-0024' });
        }
        return Promise.resolve(null);
      }),
      createQueryBuilder: jest.fn().mockImplementation((entity) => {
        if (entity === CommercialDocumentItem) return mockDocItemQb;
        throw new Error('Unexpected entity');
      }),
    };

    const mockTypeOrmRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: accountId,
        tenant_id: tenantId,
        reference_document_id: null,
        reference_document_number: null,
        notes: 'Factura Fiscal FACT-2026-0572 (Control 00-0572) emitida por Nota de Entrega #NDE-2026-0024. Crédito a 1 días (Vence: 2026-11-08).',
      }),
      manager: mockManager,
    };

    const repo = buildRepo(mockTypeOrmRepo);
    const result = await repo.findReceivableDetailItems(accountId, tenantId);

    expect(result?.source_type).toBe('COMMERCIAL_DOCUMENT');
    expect(result?.reference_document_number).toBe('NDE-2026-0024');
    expect(result?.items).toHaveLength(1);
    expect(result?.items[0].product_name).toBe('Coca-Cola Sabor Original 2 Litros');
    expect(result?.items[0].net_total).toBe(2.9);
  });

  it('should return MANUAL with empty items when no Sale or CommercialDocument matches', async () => {
    const mockManager = {
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(),
    };

    const mockTypeOrmRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: accountId,
        tenant_id: tenantId,
        reference_document_id: null,
        reference_document_number: null,
      }),
      manager: mockManager,
    };

    const repo = buildRepo(mockTypeOrmRepo);
    const result = await repo.findReceivableDetailItems(accountId, tenantId);

    expect(result).toEqual({
      account_id: accountId,
      source_type: 'MANUAL',
      reference_document_id: null,
      reference_document_number: null,
      items: [],
    });
  });
});
