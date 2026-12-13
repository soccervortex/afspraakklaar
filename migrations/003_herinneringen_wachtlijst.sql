-- Herinneringen (verzonden-vlaggen), reviewlink van de salon en de wachtlijst.
ALTER TABLE appointments ADD COLUMN reminder_24_sent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN reminder_1_sent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN followup_sent INTEGER NOT NULL DEFAULT 0;
CREATE INDEX appointments_noshow_idx ON appointments(business_slug, email, status);
ALTER TABLE businesses ADD COLUMN review_url TEXT;
CREATE TABLE waitlist (
  id TEXT PRIMARY KEY,
  business_slug TEXT NOT NULL REFERENCES businesses(slug) ON DELETE CASCADE,
  service_id TEXT NOT NULL,
  service_name TEXT NOT NULL,
  appt_date TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  invited_at BIGINT
);
CREATE INDEX waitlist_day_idx ON waitlist(business_slug, appt_date, status);
