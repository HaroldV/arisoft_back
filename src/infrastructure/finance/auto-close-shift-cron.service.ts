import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CashShift } from '../../domain/entities/cash-shift.entity';
import { SalePayment } from '../../domain/entities/sale-payment.entity';
import { Sale } from '../../domain/entities/sale.entity';
import { CashShiftStatusEnum } from '../../domain/constants/domain.constants';

@Injectable()
export class AutoCloseShiftCronService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutoCloseShiftCronService.name);
  private timer: NodeJS.Timeout | null = null;
  private isExecuting = false;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    this.logger.log('🚀 Initializing Daily Midnight Auto-Close Cash Shift Cron (00:00 VET)...');
    // Verificar cada 60 segundos
    this.timer = setInterval(() => this.checkScheduleAndExecute(), 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkScheduleAndExecute() {
    if (this.isExecuting) return;

    const now = new Date();
    // Hora en Venezuela (America/Caracas - VET)
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Caracas',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    });

    const parts = formatter.formatToParts(now);
    const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10);
    const minute = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);

    // Ejecutar exactamente a medianoche (00:00 VET)
    if (hour === 0 && minute === 0) {
      await this.executeAutoCloseShifts();
    }
  }

  /**
   * Cierra automáticamente todos los turnos que sigan en estado OPEN al finalizar la jornada.
   */
  async executeAutoCloseShifts() {
    this.isExecuting = true;
    this.logger.log('⏰ Running midnight automated cash shift closure for open shifts...');

    try {
      const shiftRepo = this.dataSource.getRepository(CashShift);
      const openShifts = await shiftRepo.find({
        where: { status: CashShiftStatusEnum.OPEN },
        relations: ['cashier'],
      });

      if (openShifts.length === 0) {
        this.logger.log('ℹ️ No open cash shifts found to auto-close.');
        this.isExecuting = false;
        return;
      }

      this.logger.log(`🔍 Found ${openShifts.length} open shift(s) to auto-close.`);

      for (const shift of openShifts) {
        try {
          // 1. Calcular efectivo esperado de ventas y cambios
          const sums = await this.dataSource.createQueryBuilder(SalePayment, 'payment')
            .select('payment.payment_method', 'method')
            .addSelect('SUM(payment.amount_original)', 'sum')
            .innerJoin(Sale, 'sale', 'sale.id = payment.sale_id')
            .where('sale.shift_id = :shiftId', { shiftId: shift.id })
            .groupBy('payment.payment_method')
            .getRawMany();

          let cashUsdSales = 0.00;
          let cashVesSales = 0.00;
          let changeUsd = 0.00;
          let changeVes = 0.00;

          for (const row of sums) {
            const sumVal = Number(row.sum || 0);
            if (row.method === 'CASH_USD') {
              cashUsdSales += sumVal;
            } else if (row.method === 'CASH_VES') {
              cashVesSales += sumVal;
            } else if (row.method === 'CHANGE_USD') {
              changeUsd += sumVal;
            } else if (row.method === 'CHANGE_VES') {
              changeVes += sumVal;
            }
          }

          const openingUsd = Number(shift.opening_balance_usd || 0);
          const openingVes = Number(shift.opening_balance_ves || 0);

          const expectedUsd = openingUsd + cashUsdSales + changeUsd;
          const expectedVes = openingVes + cashVesSales + changeVes;

          // Al ser cierre automático a medianoche, se declara lo esperado por sistema para no falsear discrepancias y permitir auditoría
          shift.status = CashShiftStatusEnum.PENDING_APPROVAL;
          shift.closed_at = new Date();
          shift.declared_cash_usd = expectedUsd;
          shift.declared_cash_ves = expectedVes;
          shift.expected_cash_usd = expectedUsd;
          shift.expected_cash_ves = expectedVes;
          shift.discrepancy_usd = 0.00;
          shift.discrepancy_ves = 0.00;

          await shiftRepo.save(shift);
          this.logger.log(
            `✅ Shift #${shift.id.slice(0, 8)} (${shift.cashier?.full_name || 'Cajero'}) auto-closed successfully at midnight. Transferred to PENDING_APPROVAL.`
          );
        } catch (shiftErr: any) {
          this.logger.error(`❌ Failed to auto-close shift #${shift.id}: ${shiftErr.message}`);
        }
      }
    } catch (err: any) {
      this.logger.error(`❌ Error executing midnight auto-close cron: ${err.message}`);
    } finally {
      this.isExecuting = false;
    }
  }
}
