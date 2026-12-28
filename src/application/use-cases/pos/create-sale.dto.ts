import { IsNotEmpty, IsOptional, IsArray, ValidateNested, IsUUID, IsNumber, Min, Max, IsString } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class CreateSaleItemDto {
  @ApiProperty({
    description: 'Identificador único (UUID) del producto a vender',
    example: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
  })
  @IsUUID()
  productId: string;

  @ApiProperty({
    description: 'Cantidad de unidades vendidas',
    example: 2,
    minimum: 1,
  })
  @IsNumber()
  @Min(1)
  quantity: number;
}

export class CreateSalePaymentDto {
  @ApiProperty({
    description: 'Método de pago de esta línea',
    example: 'CASH_USD',
  })
  @IsNotEmpty()
  @IsString()
  paymentMethod: string;

  @ApiProperty({
    description: 'Monto pagado en su moneda original',
    example: 10.00,
  })
  @IsNotEmpty()
  @IsNumber()
  @Min(0.01)
  amountOriginal: number;

  @ApiProperty({
    description: 'Moneda utilizada',
    example: 'USD',
  })
  @IsNotEmpty()
  @IsString()
  currency: string;

  @ApiProperty({
    description: 'Referencia bancaria si aplica (obligatorio para digitales)',
    example: '987654',
    required: false,
  })
  @IsOptional()
  @IsString()
  transactionReference?: string;

  @ApiProperty({
    description: 'ID de la cuenta financiera receptora (Caja/Banco)',
    example: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;

  @ApiProperty({
    description: 'Últimos 4 dígitos de la referencia (Pago Móvil / Transferencia Bs / Tarjeta)',
    example: '4512',
    required: false,
  })
  @IsOptional()
  @IsString()
  lastFourDigits?: string;

  @ApiProperty({
    description: 'Identificador del emisor: correo/alias/teléfono para Zelle o Binance ID para Binance',
    example: 'juan.perez@gmail.com',
    required: false,
  })
  @IsOptional()
  @IsString()
  senderIdentifier?: string;
}

export class SaleChangeDto {
  @ApiProperty({
    description: 'Monto original del vuelto devuelto al cliente',
    example: 5.00,
  })
  @IsNotEmpty()
  @IsNumber()
  @Min(0.01)
  amountOriginal: number;

  @ApiProperty({
    description: 'Moneda del vuelto devuelto al cliente',
    example: 'USD',
  })
  @IsNotEmpty()
  @IsString()
  currency: string;
}

export class CreateSaleDto {
  @ApiProperty({
    description: 'Tasa de cambio aplicada en la venta (por ejemplo, Bs. por USD)',
    example: 36.50,
    default: 1.0,
    required: false,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  exchangeRateApplied?: number;

  @ApiProperty({
    description: 'Justificación obligatoria si la venta provoca existencias en negativo',
    example: 'Venta autorizada por gerencia. Mercancía física disponible sin registrar factura de compra.',
    required: false,
  })
  @IsOptional()
  negativeStockJustification?: string;

  @ApiProperty({
    description: 'Listado de artículos incluidos en la venta',
    type: [CreateSaleItemDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateSaleItemDto)
  items: CreateSaleItemDto[];

  @ApiProperty({
    description: 'ID de cliente opcional asociado a la venta',
    example: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiProperty({
    description: 'Porcentaje de descuento aplicado a la venta',
    example: 10,
    required: false,
    default: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountPercent?: number;

  @ApiProperty({
    description: 'Método de pago utilizado para la venta',
    example: 'CASH_USD',
    required: false,
  })
  @IsOptional()
  @IsString()
  paymentMethod?: string;

  @ApiProperty({
    description: 'Listado de pagos fraccionados para saldar la venta',
    type: [CreateSalePaymentDto],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateSalePaymentDto)
  payments?: CreateSalePaymentDto[];

  @ApiProperty({
    description: 'Monto y moneda del vuelto entregado si aplica',
    required: false,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SaleChangeDto)
  change?: SaleChangeDto;

  @ApiProperty({
    description: 'Tipo de documento a emitir en la venta: INVOICE (Factura Fiscal) o DELIVERY_NOTE (Nota de Entrega)',
    enum: ['INVOICE', 'DELIVERY_NOTE'],
    default: 'INVOICE',
    required: false,
  })
  @IsOptional()
  @IsString()
  documentType?: 'INVOICE' | 'DELIVERY_NOTE';

  @ApiProperty({
    description: 'Indica si se aplica el impuesto (IVA) al total de la venta. Por defecto true.',
    example: true,
    required: false,
    default: true,
  })
  @IsOptional()
  applyTax?: boolean;

  @ApiProperty({
    description: 'Modalidad de entrega de los productos',
    enum: ['STORE_PICKUP', 'STORE_DELIVERY', 'FREIGHT'],
    default: 'STORE_PICKUP',
    required: false,
  })
  @IsOptional()
  @IsString()
  deliveryType?: 'STORE_PICKUP' | 'STORE_DELIVERY' | 'FREIGHT';

  @ApiProperty({
    description: 'ID de la cotización origen para sincronizar y convertir si la venta proviene de Ventas Comerciales',
    example: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  quotationId?: string;

  @ApiProperty({
    description: 'Destino o dirección de envío en caso de flete (opcional)',
    example: 'Av. Las Américas, Galpón 4, Valencia',
    required: false,
  })
  @IsOptional()
  @IsString()
  freightDestination?: string;

  @ApiProperty({
    description: 'Condición de pago de la venta (CONTADO, CREDITO_7, CREDITO_15, CREDITO_30, CREDITO_60, CREDITO_CUSTOM)',
    example: 'CREDITO_15',
    default: 'CONTADO',
    required: false,
  })
  @IsOptional()
  @IsString()
  paymentTerm?: string;

  @ApiProperty({
    description: 'Número de días de crédito otorgados al cliente (requiere cliente asociado y genera Cuenta por Cobrar automática)',
    example: 15,
    minimum: 0,
    maximum: 365,
    required: false,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(365)
  creditDays?: number;
}

