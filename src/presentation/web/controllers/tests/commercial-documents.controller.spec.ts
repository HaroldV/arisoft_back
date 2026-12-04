import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { CommercialDocumentsController } from '../commercial-documents.controller';
import { CommercialDocumentRepository } from '../../../../infrastructure/persistence/typeorm/repositories/commercial-document.repository';
import { CreateCommercialDocumentUseCase } from '../../../../application/use-cases/sales/create-commercial-document.use-case';
import { ConvertCommercialDocumentUseCase } from '../../../../application/use-cases/sales/convert-commercial-document.use-case';
import { CommercialDocumentType } from '../../../../domain/entities/commercial-document.entity';
import { ANY_MODULES_KEY, AppModule } from '../../../../infrastructure/auth/decorators/modules.decorator';
import { ANY_PERMISSIONS_KEY } from '../../../../infrastructure/auth/decorators/permissions.decorator';

describe('CommercialDocumentsController User Scoping & RBAC', () => {
  let controller: CommercialDocumentsController;
  let repo: Partial<CommercialDocumentRepository>;
  let createUseCase: Partial<CreateCommercialDocumentUseCase>;
  let convertUseCase: Partial<ConvertCommercialDocumentUseCase>;

  const tenantId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
  const docId = 'd4eebc99-9c0b-4ef8-bb6d-6bb9bd380a44';
  const cotizador1Id = 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
  const cotizador2Id = 'e5eebc99-9c0b-4ef8-bb6d-6bb9bd380a55';
  const cajeroId = 'f6eebc99-9c0b-4ef8-bb6d-6bb9bd380a66';

  beforeEach(async () => {
    repo = {
      findByType: jest.fn().mockResolvedValue([]),
      findById: jest.fn(),
      save: jest.fn((d) => Promise.resolve(d as any)),
      generateNextNumber: jest.fn(),
    };
    createUseCase = { execute: jest.fn() };
    convertUseCase = { execute: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CommercialDocumentsController],
      providers: [
        { provide: CommercialDocumentRepository, useValue: repo },
        { provide: CreateCommercialDocumentUseCase, useValue: createUseCase },
        { provide: ConvertCommercialDocumentUseCase, useValue: convertUseCase },
      ],
    }).compile();

    controller = module.get<CommercialDocumentsController>(CommercialDocumentsController);
  });

  it('should configure RequireAnyModule(POS, SALES) and RequireAnyPermissions on endpoints', () => {
    const handlers = [
      CommercialDocumentsController.prototype.getDocuments,
      CommercialDocumentsController.prototype.getDocumentById,
      CommercialDocumentsController.prototype.createDocument,
      CommercialDocumentsController.prototype.convertDocument,
      CommercialDocumentsController.prototype.updateDocumentStatus,
    ];

    for (const handler of handlers) {
      const modules = Reflect.getMetadata(ANY_MODULES_KEY, handler);
      const permissions = Reflect.getMetadata(ANY_PERMISSIONS_KEY, handler);
      expect(modules).toEqual(expect.arrayContaining([AppModule.POS, AppModule.SALES]));
      expect(permissions).toEqual(
        expect.arrayContaining(['pos:create', 'sales:quotations', 'sales:orders', 'sales:deliveries']),
      );
    }
  });

  it('should pass userId filter when requesting user is a SELLER/Cotizador without pos:create', async () => {
    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador1Id,
        role: 'SELLER',
        permissions: ['sales:quotations'],
      },
    };

    await controller.getDocuments(tenantId, CommercialDocumentType.QUOTATION, '', req);

    expect(repo.findByType).toHaveBeenCalledWith(
      tenantId,
      CommercialDocumentType.QUOTATION,
      '',
      cotizador1Id,
    );
  });

  it('should NOT pass userId filter when requesting user is Cashier with pos:create', async () => {
    const req = {
      user: {
        tenant_id: tenantId,
        sub: cajeroId,
        role: 'CASHIER',
        permissions: ['pos:create'],
      },
    };

    await controller.getDocuments(tenantId, CommercialDocumentType.QUOTATION, '', req);

    expect(repo.findByType).toHaveBeenCalledWith(
      tenantId,
      CommercialDocumentType.QUOTATION,
      '',
      undefined,
    );
  });

  it('should NOT pass userId filter when requesting user is OWNER or ADMIN', async () => {
    const req = {
      user: {
        tenant_id: tenantId,
        sub: 'c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
        role: 'OWNER',
      },
    };

    await controller.getDocuments(tenantId, CommercialDocumentType.QUOTATION, '', req);

    expect(repo.findByType).toHaveBeenCalledWith(
      tenantId,
      CommercialDocumentType.QUOTATION,
      '',
      undefined,
    );
  });

  it('should throw ForbiddenException when Cotizador 2 calls getDocumentById on Cotizador 1 document', async () => {
    (repo.findById as jest.Mock).mockResolvedValue({
      id: docId,
      tenant_id: tenantId,
      created_by_user_id: cotizador1Id,
    });

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador2Id,
        role: 'SELLER',
        permissions: ['sales:quotations'],
      },
    };

    await expect(controller.getDocumentById(docId, tenantId, req)).rejects.toThrow(ForbiddenException);
  });

  it('should allow Cotizador 1 to access own document via getDocumentById', async () => {
    const doc = { id: docId, tenant_id: tenantId, created_by_user_id: cotizador1Id };
    (repo.findById as jest.Mock).mockResolvedValue(doc);

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador1Id,
        role: 'SELLER',
        permissions: ['sales:quotations'],
      },
    };

    const result = await controller.getDocumentById(docId, tenantId, req);
    expect(result).toEqual(doc);
  });

  it('should allow Cashier with pos:create to access Cotizador 1 document via getDocumentById', async () => {
    const doc = { id: docId, tenant_id: tenantId, created_by_user_id: cotizador1Id };
    (repo.findById as jest.Mock).mockResolvedValue(doc);

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cajeroId,
        role: 'CASHIER',
        permissions: ['pos:create'],
      },
    };

    const result = await controller.getDocumentById(docId, tenantId, req);
    expect(result).toEqual(doc);
  });

  it('should throw ForbiddenException when Cotizador 2 calls updateDocumentStatus on Cotizador 1 document', async () => {
    (repo.findById as jest.Mock).mockResolvedValue({
      id: docId,
      tenant_id: tenantId,
      created_by_user_id: cotizador1Id,
      status: 'SENT',
    });

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador2Id,
        role: 'SELLER',
        permissions: ['sales:quotations'],
      },
    };

    await expect(
      controller.updateDocumentStatus(docId, tenantId, { status: 'ACCEPTED' }, req),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should allow Cashier with pos:create to update status of Cotizador 1 document', async () => {
    const doc = {
      id: docId,
      tenant_id: tenantId,
      created_by_user_id: cotizador1Id,
      status: 'SENT',
    };
    (repo.findById as jest.Mock).mockResolvedValue(doc);

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cajeroId,
        role: 'CASHIER',
        permissions: ['pos:create'],
      },
    };

    const result = await controller.updateDocumentStatus(docId, tenantId, { status: 'ACCEPTED' }, req);
    expect(result.status).toBe('ACCEPTED');
  });

  it('should throw ForbiddenException when Cotizador 2 calls convertDocument on Cotizador 1 document', async () => {
    (repo.findById as jest.Mock).mockResolvedValue({
      id: docId,
      tenant_id: tenantId,
      document_type: CommercialDocumentType.QUOTATION,
      created_by_user_id: cotizador1Id,
    });

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador2Id,
        role: 'SELLER',
        permissions: ['sales:quotations', 'sales:orders'],
      },
    };

    await expect(
      controller.convertDocument(docId, tenantId, { target_type: CommercialDocumentType.SALES_ORDER }, req),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should throw ForbiddenException when Cotizador with only sales:quotations queries or creates SALES_ORDER or DELIVERY_NOTE', async () => {
    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador1Id,
        role: 'SELLER',
        permissions: ['sales:quotations'],
      },
    };

    await expect(
      controller.getDocuments(tenantId, CommercialDocumentType.SALES_ORDER, '', req),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.createDocument(tenantId, { document_type: CommercialDocumentType.DELIVERY_NOTE } as any, req),
    ).rejects.toThrow(ForbiddenException);

    (repo.findById as jest.Mock).mockResolvedValue({
      id: docId,
      tenant_id: tenantId,
      document_type: CommercialDocumentType.SALES_ORDER,
      created_by_user_id: cotizador1Id,
    });
    await expect(controller.getDocumentById(docId, tenantId, req)).rejects.toThrow(ForbiddenException);
    await expect(
      controller.updateDocumentStatus(docId, tenantId, { status: 'ACCEPTED' }, req),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should allow Cotizador to convert own quotation when holding both source and target document permissions', async () => {
    (repo.findById as jest.Mock).mockResolvedValue({
      id: docId,
      tenant_id: tenantId,
      document_type: CommercialDocumentType.QUOTATION,
      created_by_user_id: cotizador1Id,
    });
    (convertUseCase.execute as jest.Mock).mockResolvedValue({ id: 'converted-id' });

    const req = {
      user: {
        tenant_id: tenantId,
        sub: cotizador1Id,
        role: 'SELLER',
        permissions: ['sales:quotations', 'sales:orders'],
      },
    };

    const res = await controller.convertDocument(
      docId,
      tenantId,
      { target_type: CommercialDocumentType.SALES_ORDER },
      req,
    );
    expect(res).toEqual({ id: 'converted-id' });
    expect(convertUseCase.execute).toHaveBeenCalled();
  });
});
