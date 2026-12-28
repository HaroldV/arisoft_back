import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { SalesController } from '../sales.controller';
import { CreateSaleUseCase } from '../../../../application/use-cases/pos/create-sale.use-case';
import { EmitSalesNoteUseCase } from '../../../../application/use-cases/pos/emit-sales-note.use-case';
import { SaleRepository } from '../../../../infrastructure/persistence/typeorm/repositories/sale.repository';
import { SalesFiscalNoteRepository } from '../../../../infrastructure/persistence/typeorm/repositories/sales-fiscal-note.repository';
import { JwtAuthGuard } from '../../../../infrastructure/auth/guards/jwt-auth.guard';
import { ModulesGuard } from '../../../../infrastructure/auth/guards/modules.guard';
import { PermissionsGuard } from '../../../../infrastructure/auth/guards/permissions.guard';
import { Sale } from '../../../../domain/entities/sale.entity';
import { Client } from '../../../../domain/entities/client.entity';
import { AccountReceivable } from '../../../../domain/entities/account-receivable.entity';
import { AccountStatusEnum, PaymentTermEnum, SaleStatusEnum } from '../../../../domain/constants/domain.constants';

describe('SalesController E2E (POST /sales - Credit Days & Automatic CxC)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let savedEntities: Array<{ entity: any; data: any }>;

  const tenantId = '69430cba-f5b2-4cf2-b7e3-721394c1765c';
  const userId = '11111111-1111-4111-8111-111111111111';
  const clientId = '22222222-2222-4222-8222-222222222222';
  const productId = '33333333-3333-4333-8333-333333333333';

  beforeAll(async () => {
    savedEntities = [];

    const mockManager = {
      count: jest.fn().mockResolvedValue(1),
      findOne: jest.fn().mockImplementation((entity, opts) => {
        if (entity === Client && opts?.where?.id === clientId) {
          return Promise.resolve({ id: clientId, tenant_id: tenantId, name: 'Comercial Los Andes C.A.', tax_id: 'J-40123456-7' });
        }
        return Promise.resolve(null);
      }),
      save: jest.fn().mockImplementation((entity, data) => {
        const record = { ...data };
        if (entity === Sale && !record.id) record.id = 'sale-e2e-1';
        if (entity === AccountReceivable && !record.id) record.id = 'cxc-e2e-1';
        savedEntities.push({ entity, data: record });
        return Promise.resolve(record);
      }),
      delete: jest.fn().mockResolvedValue({}),
    };

    const realCreateSaleUseCase = new CreateSaleUseCase(
      {} as any,
      {
        findByIds: jest.fn().mockResolvedValue([
          { id: productId, name: 'Batería 12V', sku: 'BAT-12V', price_usd: 80, cost_usd: 50, tax_rate: 16, product_type: 'SIMPLE' },
        ]),
      } as any,
      { getCurrentStocks: jest.fn().mockResolvedValue(new Map([[productId, 10]])) } as any,
      { findById: jest.fn().mockResolvedValue({ id: tenantId, settings: { allow_negative_stock: false } }) } as any,
      { getNextRangeNumbers: jest.fn().mockResolvedValue({ documentNumber: 'FAC-000099', controlNumber: 'CTRL-000099' }) } as any,
      { findActiveShift: jest.fn().mockResolvedValue({ id: 'shift-1', branch_id: 'branch-1', branch: { default_warehouse_id: 'wh-1' } }) } as any,
      { transaction: jest.fn().mockImplementation((cb) => cb(mockManager)), getRepository: jest.fn() } as any,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [SalesController],
      providers: [
        { provide: CreateSaleUseCase, useValue: realCreateSaleUseCase },
        { provide: EmitSalesNoteUseCase, useValue: {} },
        { provide: SaleRepository, useValue: {} },
        { provide: SalesFiscalNoteRepository, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = { userId, tenant_id: tenantId, role: 'OWNER', permissions: ['pos:create'] };
          return true;
        },
      })
      .overrideGuard(ModulesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0);
    const addr = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    savedEntities.length = 0;
  });

  it('HTTP 201: creates a 30-day credit sale and automatically generates a PENDING AccountReceivable', async () => {
    const res = await fetch(`${baseUrl}/sales`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tenantId,
      },
      body: JSON.stringify({
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_30,
        creditDays: 30,
        exchangeRateApplied: 40,
        applyTax: false,
        payments: [],
        items: [{ productId, quantity: 2 }],
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.isCreditSale).toBe(true);
    expect(body.creditDays).toBe(30);
    expect(body.paymentTerm).toBe('CREDITO_30');
    expect(body.accountReceivableId).toBe('cxc-e2e-1');

    const savedSale = savedEntities.find((e) => e.entity === Sale)?.data;
    expect(savedSale.status).toBe(SaleStatusEnum.CREDIT);

    const savedCxc = savedEntities.find((e) => e.entity === AccountReceivable)?.data;
    expect(savedCxc).toBeDefined();
    expect(savedCxc.balance_due).toBe(160);
    expect(savedCxc.status).toBe(AccountStatusEnum.PENDING);
    expect(savedCxc.reference_document_id).toBe('sale-e2e-1');
  });

  it('HTTP 400: rejects creditDays > 365 via DTO ValidationPipe', async () => {
    const res = await fetch(`${baseUrl}/sales`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tenantId,
      },
      body: JSON.stringify({
        clientId,
        paymentTerm: PaymentTermEnum.CREDITO_CUSTOM,
        creditDays: 500,
        items: [{ productId, quantity: 1 }],
      }),
    });
    expect(res.status).toBe(400);
  });

  it('HTTP 400: rejects credit sale without clientId', async () => {
    const res = await fetch(`${baseUrl}/sales`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tenantId,
      },
      body: JSON.stringify({
        paymentTerm: PaymentTermEnum.CREDITO_15,
        creditDays: 15,
        items: [{ productId, quantity: 1 }],
      }),
    });
    expect(res.status).toBe(400);
  });
});
