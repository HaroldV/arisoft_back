import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AccountsController } from '../accounts.controller';
import { AccountReceivableRepository } from '../../../../infrastructure/persistence/typeorm/repositories/account-receivable.repository';
import { AccountPayableRepository } from '../../../../infrastructure/persistence/typeorm/repositories/account-payable.repository';
import { JwtAuthGuard } from '../../../../infrastructure/auth/guards/jwt-auth.guard';
import { ModulesGuard } from '../../../../infrastructure/auth/guards/modules.guard';
import { PermissionsGuard } from '../../../../infrastructure/auth/guards/permissions.guard';

describe('AccountsController E2E (GET /accounts/receivables/:id/items)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let mockReceivableRepo: any;

  const tenantId = '69430cba-f5b2-4cf2-b7e3-721394c1765c';
  const otherTenantId = 'e89b2b51-7f93-41c6-932d-9610f44101e4';
  const accountId = 'f6937abf-a719-4e48-86eb-2c7135b845a0';

  beforeAll(async () => {
    mockReceivableRepo = {
      findReceivableDetailItems: jest.fn(),
      findAccountsByTenant: jest.fn().mockResolvedValue([]),
      calculateSummaryKPIs: jest.fn().mockResolvedValue({}),
      getPendingSummary: jest.fn().mockResolvedValue({ count: 0, total_balance_due: 0 }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [AccountsController],
      providers: [
        { provide: AccountReceivableRepository, useValue: mockReceivableRepo },
        { provide: AccountPayableRepository, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = { tenant_id: tenantId, sub: '11111111-1111-1111-1111-111111111111', role: 'OWNER', permissions: ['banks:view'] };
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
    jest.clearAllMocks();
  });

  it('HTTP 200: returns sold items detail when clicking eye icon on a CxC record', async () => {
    mockReceivableRepo.findReceivableDetailItems.mockResolvedValueOnce({
      account_id: accountId,
      source_type: 'SALE',
      reference_document_id: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
      reference_document_number: 'FAC-00015',
      items: [
        {
          id: 'si-1',
          product_id: 'p-1',
          product_name: 'Caucho 185/65R15',
          sku: 'CAU-185',
          quantity: 4,
          unit_price_usd: 55,
          tax_usd: 0,
          net_total: 220,
        },
      ],
    });

    const res = await fetch(`${baseUrl}/accounts/receivables/${accountId}/items`, {
      headers: { 'x-tenant-id': tenantId },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.source_type).toBe('SALE');
    expect(body.reference_document_number).toBe('FAC-00015');
    expect(body.items).toHaveLength(1);
    expect(body.items[0].product_name).toBe('Caucho 185/65R15');
    expect(body.items[0].net_total).toBe(220);
  });

  it('HTTP 400: rejects invalid non-UUID receivable ID', async () => {
    const res = await fetch(`${baseUrl}/accounts/receivables/invalid-id/items`, {
      headers: { 'x-tenant-id': tenantId },
    });
    expect(res.status).toBe(400);
  });

  it('HTTP 403: enforces strict multi-tenant isolation on x-tenant-id mismatch', async () => {
    const res = await fetch(`${baseUrl}/accounts/receivables/${accountId}/items`, {
      headers: { 'x-tenant-id': otherTenantId },
    });
    expect(res.status).toBe(403);
  });

  it('HTTP 404: returns Not Found when receivable account does not exist', async () => {
    mockReceivableRepo.findReceivableDetailItems.mockResolvedValueOnce(null);
    const res = await fetch(`${baseUrl}/accounts/receivables/${accountId}/items`, {
      headers: { 'x-tenant-id': tenantId },
    });
    expect(res.status).toBe(404);
  });
});
