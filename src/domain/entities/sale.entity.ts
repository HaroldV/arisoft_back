import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn } from 'typeorm';
import { PaymentTermEnum, SaleStatusEnum } from '../constants/domain.constants';

@Entity('sales')
export class Sale {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  tenant_id: string;

  @Column({ type: 'uuid' })
  user_id: string;

  @Column({ type: 'numeric', precision: 12, scale: 4 })
  total_amount_usd: number;

  @Column({ type: 'numeric', precision: 12, scale: 4 })
  exchange_rate_applied: number;

  @Column({ default: SaleStatusEnum.PAID })
  status: string;

  @Column({ type: 'uuid', nullable: true })
  client_id?: string;

  @Column({ type: 'varchar', nullable: true })
  invoice_number?: string;

  @Column({ type: 'varchar', nullable: true })
  control_number?: string;

  @Column({ name: 'payment_method', type: 'varchar', nullable: true })
  payment_method?: string;

  @Column({ type: 'varchar', length: 50, nullable: true, default: PaymentTermEnum.CONTADO })
  payment_term?: string;

  @Column({ type: 'integer', nullable: true, default: 0 })
  credit_days?: number;

  @Column({ type: 'date', nullable: true })
  due_date?: string | null;

  @Column({ type: 'uuid', nullable: true })
  shift_id?: string;

  @Column({ type: 'uuid', nullable: true })
  branch_id?: string;

  @CreateDateColumn()
  created_at: Date;

  constructor(partial: Partial<Sale>) {
    Object.assign(this, partial);
  }
}
