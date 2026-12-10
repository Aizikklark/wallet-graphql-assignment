ALTER TABLE "transactions"
  ADD COLUMN "request_key" TEXT,
  ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP,
  ADD CONSTRAINT "transactions_request_key_key" UNIQUE ("request_key");

SELECT setval(
  pg_get_serial_sequence('transactions', 'id'),
  (SELECT MAX("id") FROM "transactions")
);