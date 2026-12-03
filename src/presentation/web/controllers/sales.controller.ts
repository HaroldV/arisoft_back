import { Controller, Post, Get, Param, Body, Headers, UseGuards, Req, ForbiddenException, BadRequestException, NotFoundException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader, ApiBody, ApiBearerAuth } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import { CreateSaleUseCase } from '../../../application/use-cases/pos/create-sale.use-case';
import { CreateSaleDto } from '../../../application/use-cases/pos/create-sale.dto';
import { EmitSalesNoteUseCase, EmitSalesNoteDto } from '../../../application/use-cases/pos/emit-sales-note.use-case';
import { SaleRepository } from '../../../infrastructure/persistence/typeorm/repositories/sale.repository';
import { SalesFiscalNoteRepository } from '../../../infrastructure/persistence/typeorm/repositories/sales-fiscal-note.repository';
import { ModulesGuard } from '../../../infrastructure/auth/guards/modules.guard';
import { JwtAuthGuard } from '../../../infrastructure/auth/guards/jwt-auth.guard';
import { RequiredModules, AppModule } from '../../../infrastructure/auth/decorators/modules.decorator';
import { PermissionsGuard } from '../../../infrastructure/auth/guards/permissions.guard';
import { RequiredPermissions } from '../../../infrastructure/auth/decorators/permissions.decorator';

@ApiTags('Sales')
@ApiBearerAuth()
@Controller('sales')
@UseGuards(JwtAuthGuard, ModulesGuard, PermissionsGuard)
export class SalesController {
  constructor(
    private readonly createSaleUseCase: CreateSaleUseCase,
    private readonly emitSalesNoteUseCase: EmitSalesNoteUseCase,
    private readonly saleRepo: SaleRepository,
    private readonly salesFiscalNoteRepo: SalesFiscalNoteRepository,
  ) {}

  @Get()
  @RequiredModules(AppModule.POS)
  @RequiredPermissions('pos:create')
  @ApiOperation({ summary: 'Get sales history for the tenant' })
  @ApiHeader({ name: 'x-tenant-id', required: true, description: 'Tenant Identifier' })
  async getSales(
    @Headers('x-tenant-id') tenantId: string,
    @Req() req: any,
  ) {
    if (!tenantId || !isUUID(tenantId)) {
      throw new BadRequestException('x-tenant-id must be a valid UUID');
    }
    if (tenantId !== req.user.tenant_id) {
      throw new ForbiddenException('Tenant ID does not match authenticated session');
    }
    return this.saleRepo.findSalesWithCashier();
  }

  @Get('notes')
  @RequiredModules(AppModule.POS)
  @RequiredPermissions('pos:create')
  @ApiOperation({ summary: 'Get sales notes history for the tenant' })
  @ApiHeader({ name: 'x-tenant-id', required: true, description: 'Tenant Identifier' })
  async getSalesNotes(
    @Headers('x-tenant-id') tenantId: string,
    @Req() req: any,
  ) {
    if (!tenantId || !isUUID(tenantId)) {
      throw new BadRequestException('x-tenant-id must be a valid UUID');
    }
    if (tenantId !== req.user.tenant_id) {
      throw new ForbiddenException('Tenant ID does not match authenticated session');
    }
    return this.salesFiscalNoteRepo.findNotesList();
  }

  @Get('notes/:id')
  @RequiredModules(AppModule.POS)
  @RequiredPermissions('pos:create')
  @ApiOperation({ summary: 'Get sales note details by ID' })
  @ApiHeader({ name: 'x-tenant-id', required: true, description: 'Tenant Identifier' })
  async getSalesNoteDetails(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantId: string,
    @Req() req: any,
  ) {
    if (!tenantId || !isUUID(tenantId)) {
      throw new BadRequestException('x-tenant-id must be a valid UUID');
    }
    if (tenantId !== req.user.tenant_id) {
      throw new ForbiddenException('Tenant ID does not match authenticated session');
    }
    if (!id || !isUUID(id)) {
      throw new BadRequestException('Note ID must be a valid UUID');
    }
    const result = await this.salesFiscalNoteRepo.findNoteDetails(id);
    if (!result) {
      throw new NotFoundException(`Sales Note with ID ${id} not found`);
    }
    return result;
  }

  @Get(':id')
  @RequiredModules(AppModule.POS)
  @RequiredPermissions('pos:create')
  @ApiOperation({ summary: 'Get sale details by ID' })
  @ApiHeader({ name: 'x-tenant-id', required: true, description: 'Tenant Identifier' })
  async getSaleDetails(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantId: string,
    @Req() req: any,
  ) {
    if (id === 'documents' || id === 'notes') {
      throw new NotFoundException(`Ruta no encontrada para ${id}`);
    }
    if (!tenantId || !isUUID(tenantId)) {
      throw new BadRequestException('x-tenant-id must be a valid UUID');
    }
    if (tenantId !== req.user.tenant_id) {
      throw new ForbiddenException('Tenant ID does not match authenticated session');
    }
    if (!id || !isUUID(id)) {
      throw new BadRequestException('Sale ID must be a valid UUID');
    }
    const result = await this.saleRepo.findSaleDetails(id);
    if (!result) {
      throw new NotFoundException(`Sale with ID ${id} not found`);
    }
    return result;
  }

  @Post()
  @RequiredModules(AppModule.POS)
  @RequiredPermissions('pos:create')
  @ApiOperation({ summary: 'Register a POS sale and deduct products stock' })
  @ApiHeader({ name: 'x-tenant-id', required: true, description: 'Tenant Identifier (must match authenticated tenant)' })
  @ApiBody({ type: CreateSaleDto, description: 'Datos de la venta a registrar y productos a descontar' })
  async createSale(
    @Headers('x-tenant-id') tenantId: string,
    @Body() dto: CreateSaleDto,
    @Req() req: any,
  ) {
    if (!tenantId || !isUUID(tenantId)) {
      throw new BadRequestException('x-tenant-id must be a valid UUID');
    }
    if (tenantId !== req.user.tenant_id) {
      throw new ForbiddenException('Tenant ID does not match authenticated session');
    }
    const user = {
      id: req.user.userId,
      role: req.user.role,
      permissions: req.user.permissions || [],
    };
    try {
      return await this.createSaleUseCase.execute(tenantId, user, dto);
    } catch (err: any) {
      console.error('❌ Error in SalesController.createSale:', err);
      throw err;
    }
  }

  @Post('notes')
  @RequiredModules(AppModule.POS)
  @RequiredPermissions('pos:refund')
  @ApiOperation({ summary: 'Emit a sales note (Credit/Debit)' })
  @ApiHeader({ name: 'x-tenant-id', required: true, description: 'Tenant Identifier' })
  async emitSalesNote(
    @Headers('x-tenant-id') tenantId: string,
    @Body() dto: EmitSalesNoteDto,
    @Req() req: any,
  ) {
    if (!tenantId || !isUUID(tenantId)) {
      throw new BadRequestException('x-tenant-id must be a valid UUID');
    }
    if (tenantId !== req.user.tenant_id) {
      throw new ForbiddenException('Tenant ID does not match authenticated session');
    }
    const userId = req.user.userId;
    const ipAddress = req.ip || '127.0.0.1';
    return this.emitSalesNoteUseCase.execute(tenantId, userId, ipAddress, dto);
  }
}
