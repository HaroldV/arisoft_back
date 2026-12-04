import { WarehouseLocationsController } from './warehouse-locations.controller';
import { ANY_MODULES_KEY, MODULES_KEY, AppModule } from '../../../infrastructure/auth/decorators/modules.decorator';

describe('WarehouseLocationsController RBAC Metadata', () => {
  it('should not set class-level MODULES_KEY so POS/SALES can read warehouse locations', () => {
    expect(Reflect.getMetadata(MODULES_KEY, WarehouseLocationsController)).toBeUndefined();
  });

  it('should allow INVENTORY, POS and SALES modules on GET /inventory/warehouse-locations', () => {
    const modules = Reflect.getMetadata(ANY_MODULES_KEY, WarehouseLocationsController.prototype.findAll);
    expect(modules).toEqual(expect.arrayContaining([AppModule.INVENTORY, AppModule.POS, AppModule.SALES]));
  });

  it('should keep create, getTree and delete restricted to INVENTORY module', () => {
    for (const handler of [
      WarehouseLocationsController.prototype.create,
      WarehouseLocationsController.prototype.getTree,
      WarehouseLocationsController.prototype.delete,
    ]) {
      expect(Reflect.getMetadata(MODULES_KEY, handler)).toEqual([AppModule.INVENTORY]);
    }
  });
});
