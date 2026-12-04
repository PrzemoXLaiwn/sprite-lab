-- Keep payment rows when an account is deleted. Identity columns are cleared
-- by the account-deletion service; this only stops ON DELETE CASCADE from
-- removing the ledger. Safe for existing writers: they still set user_id.
-- Apply before the self-service delete route is used.

ALTER TABLE public.credit_transactions
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.credit_transactions
  DROP CONSTRAINT IF EXISTS credit_transactions_user_id_fkey;

ALTER TABLE public.credit_transactions
  ADD CONSTRAINT credit_transactions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id)
  ON UPDATE CASCADE
  ON DELETE SET NULL;
