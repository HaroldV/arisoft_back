import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AutoCloseShiftCronService } from '../auto-close-shift-cron.service';
import { CashShift } from '../../../domain/entities/cash-shift.entity';
import { CashShiftStatusEnum } from '../../../domain/constants/domain.constants';

describe('AutoCloseShiftCronService', () => {
  let service: AutoCloseShiftCronService;
  let mockDataSource: any;
  let mockShiftRepo: any;

  beforeEach(async () => {
    mockShiftRepo = {
      find: jest.fn(),
      save: jest.fn().mockImplementation((shift) => Promise.resolve(shift)),
    };

    mockDataSource = {
      getRepository: jest.fn().mockReturnValue(mockShiftRepo),
      createQueryBuilder: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([
          { method: 'CASH_USD', sum: '50.00' },
          { method: 'CHANGE_USD', sum: '-5.00' },
        ]),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AutoCloseShiftCronService,
        { provide: DataSource, useValue: mockDataSource },
      ],
    }).compile();

    service = module.get<AutoCloseShiftCronService>(AutoCloseShiftCronService);
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should auto-close open shifts and calculate expected cash at midnight', async () => {
    const openShift = new CashShift({
      id: 'shift-123',
      tenant_id: 'tenant-123',
      status: CashShiftStatusEnum.OPEN,
      opening_balance_usd: 100.0,
      opening_balance_ves: 0.0,
      cashier: { full_name: 'Cajero Prueba' } as any,
    });

    mockShiftRepo.find.mockResolvedValue([openShift]);

    await service.executeAutoCloseShifts();

    expect(mockShiftRepo.find).toHaveBeenCalledWith({
      where: { status: CashShiftStatusEnum.OPEN },
      relations: ['cashier'],
    });

    expect(openShift.status).toBe(CashShiftStatusEnum.PENDING_APPROVAL);
    expect(openShift.expected_cash_usd).toBe(100.0 + 50.0 - 5.0); // 145.00
    expect(openShift.declared_cash_usd).toBe(145.0);
    expect(openShift.discrepancy_usd).toBe(0.0);
    expect(mockShiftRepo.save).toHaveBeenCalledWith(openShift);
  });

  it('should do nothing if no shifts are open', async () => {
    mockShiftRepo.find.mockResolvedValue([]);

    await service.executeAutoCloseShifts();

    expect(mockShiftRepo.save).not.toHaveBeenCalled();
  });
});
