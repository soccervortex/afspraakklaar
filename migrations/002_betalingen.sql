-- Elke salon een eigen Stripe-account voor aanbetalingen, en een abonnement bij het platform.
ALTER TABLE businesses ADD COLUMN stripe_account TEXT;
ALTER TABLE businesses ADD COLUMN stripe_ready INTEGER NOT NULL DEFAULT 0;
ALTER TABLE businesses ADD COLUMN sub_checkout TEXT;
ALTER TABLE businesses ADD COLUMN sub_id TEXT;
ALTER TABLE businesses ADD COLUMN sub_customer TEXT;
ALTER TABLE businesses ADD COLUMN sub_status TEXT;
ALTER TABLE appointments ADD COLUMN payment_account TEXT;
