-- Additive-only DDL migration: add credit payment terms and due dates to sales and accounts_receivable
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS payment_term VARCHAR(50) DEFAULT 'CONTADO',
  ADD COLUMN IF NOT EXISTS credit_days INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS due_date DATE NULL;

ALTER TABLE accounts_receivable
  ADD COLUMN IF NOT EXISTS credit_days INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS due_date DATE NULL;
