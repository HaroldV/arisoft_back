import { DataSource } from 'typeorm';
import { createTestDataSource, resetAndMigrateTestDatabase } from './test-db.helper';

describe('PostgreSQL Integration: 01 - SQL Migrations & Schema Integrity', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = await createTestDataSource();
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('applies all SQL migrations from an empty database and creates required core tables and columns', async () => {
    const report = await resetAndMigrateTestDatabase(dataSource);

    expect(report.totalFiles).toBeGreaterThanOrEqual(50);
    expect(report.applied).toContain('001_initial_schema.sql');
    expect(report.applied).toContain('058_add_credit_days_to_sales_and_receivables.sql');

    // Verify critical tables exist in real PostgreSQL
    const requiredTables = [
      'tenants',
      'users',
      'products',
      'stocks',
      'clients',
      'sales',
      'sale_items',
      'sale_payments',
      'bank_accounts',
      'bank_movements',
      'accounts_receivable',
      'accounts_payable',
      'account_payments',
      'commercial_documents',
      'commercial_document_items',
    ];

    const tableRows: Array<{ table_name: string }> = await dataSource.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';`,
    );
    const existingTables = new Set(tableRows.map((r) => r.table_name));

    for (const table of requiredTables) {
      expect(existingTables.has(table)).toBe(true);
    }

    // Verify migration 058 columns exist on sales and accounts_receivable
    const salesCols: Array<{ column_name: string }> = await dataSource.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'sales';`,
    );
    const salesColSet = new Set(salesCols.map((c) => c.column_name));
    expect(salesColSet.has('payment_term')).toBe(true);
    expect(salesColSet.has('credit_days')).toBe(true);
    expect(salesColSet.has('due_date')).toBe(true);

    const cxcCols: Array<{ column_name: string }> = await dataSource.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'accounts_receivable';`,
    );
    const cxcColSet = new Set(cxcCols.map((c) => c.column_name));
    expect(cxcColSet.has('credit_days')).toBe(true);
    expect(cxcColSet.has('due_date')).toBe(true);
    expect(cxcColSet.has('reference_document_id')).toBe(true);
    expect(cxcColSet.has('reference_document_number')).toBe(true);
  });
});
