-- Eerste schema: accounts, sessies, salons, diensten en afspraken.
-- Bewust alleen portable SQL (werkt op PostgreSQL en SQLite).
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE businesses (
  slug TEXT PRIMARY KEY,
  user_id TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  description TEXT NOT NULL,
  hours TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  business_slug TEXT NOT NULL REFERENCES businesses(slug) ON DELETE CASCADE,
  name TEXT NOT NULL,
  duration INTEGER NOT NULL,
  price INTEGER NOT NULL,
  deposit_percent INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX services_business_idx ON services(business_slug);

CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  business_slug TEXT NOT NULL REFERENCES businesses(slug) ON DELETE CASCADE,
  service_id TEXT NOT NULL,
  service_name TEXT NOT NULL,
  duration INTEGER NOT NULL,
  price INTEGER NOT NULL,
  deposit INTEGER NOT NULL,
  appt_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  payment_provider TEXT,
  payment_id TEXT,
  checkout_url TEXT,
  payment_note TEXT
);
CREATE INDEX appointments_day_idx ON appointments(business_slug, appt_date);
CREATE INDEX appointments_status_idx ON appointments(status, expires_at);
