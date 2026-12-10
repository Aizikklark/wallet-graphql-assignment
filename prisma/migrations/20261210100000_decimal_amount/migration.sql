ALTER TABLE "transactions"
  ALTER COLUMN "amount" TYPE NUMERIC(18, 2)
  USING round("amount"::numeric, 2);