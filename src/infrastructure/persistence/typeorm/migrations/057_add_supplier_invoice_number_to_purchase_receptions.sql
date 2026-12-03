-- Add supplier_invoice_number column to purchase_reception_notes (TK-06)
ALTER TABLE purchase_reception_notes
  ADD COLUMN IF NOT EXISTS supplier_invoice_number VARCHAR(100) NULL;
