-- Fitur pembayaran split (QRIS + Tunai) pada kasir POS

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'payment_method_type' AND e.enumlabel = 'qris_cash'
  ) THEN
    ALTER TYPE payment_method_type ADD VALUE 'qris_cash';
  END IF;
END $$;

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS qris_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_amount NUMERIC(15,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN transactions.qris_amount IS 'Porsi pembayaran melalui QRIS (untuk metode qris_cash)';
COMMENT ON COLUMN transactions.cash_amount IS 'Porsi pembayaran melalui Tunai (untuk metode qris_cash)';
