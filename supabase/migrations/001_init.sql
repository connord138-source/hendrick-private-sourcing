-- Private party sourcing: initial schema (Supabase Postgres 15+, also runs in PGlite).
-- Roles (anon, authenticated, service_role) are provided by Supabase.

create table cars (
  id uuid primary key default gen_random_uuid(),
  vin text,
  fuzzy_key text not null,                -- year|make|model|floor(mileage/1000), lowercased; '?' when mileage is null
  year integer,
  make text not null,
  model text,
  trim text,
  mileage integer,
  status text not null default 'new'
    check (status in ('new', 'needs_vin', 'pending_value', 'valued', 'error')),
  alert text check (alert in ('push', 'review', 'page', 'no_deal')),
  alerted_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  is_relist boolean not null default false,
  distance_miles integer,
  title_status text,
  last_event text check (last_event in ('new', 'relist', 'price_drop')),
  last_event_at timestamptz,
  retry_after timestamptz
);

-- A VIN identifies one car; cars without a VIN may share a fuzzy_key.
create unique index cars_vin_key on cars (vin) where vin is not null;
create index cars_fuzzy_key_idx on cars (fuzzy_key);
create index cars_last_event_at_idx on cars (last_event_at desc);

create table posts (
  id uuid primary key default gen_random_uuid(),
  car_id uuid not null references cars (id) on delete cascade,
  source text not null check (source in ('facebook', 'craigslist')),
  source_id text not null,
  url text not null,
  title text,
  description text,
  price integer,
  location_text text,
  photo_urls jsonb not null default '[]'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (source, source_id)
);
create index posts_car_id_idx on posts (car_id);

create table price_history (
  post_id uuid not null references posts (id) on delete cascade,
  price integer,
  seen_at timestamptz not null default now()
);
create index price_history_post_id_idx on price_history (post_id, seen_at);

create table valuations (
  car_id uuid not null references cars (id) on delete cascade,
  market_value integer,
  range_low integer,
  range_high integer,
  confidence text check (confidence in ('high', 'low', 'very_low', 'withheld')),
  listings integer,
  withheld text[] not null default '{}',
  max_buy integer,
  margin numeric(4, 3),
  raw jsonb,
  valued_at timestamptz not null default now()
);
create index valuations_car_id_idx on valuations (car_id, valued_at desc);

create table outcomes (
  car_id uuid primary key references cars (id) on delete cascade,
  status text not null check (status in ('passed', 'contacted', 'bought', 'sold')),
  price_paid integer,
  sold_price integer,
  notes text,
  updated_at timestamptz not null default now()
);

create table settings (
  id integer primary key check (id = 1),
  data jsonb not null
);

insert into settings (id, data) values (1, '{
  "margins": {"under": 0.2, "mid": 0.15, "over": 0.1},
  "marginBreaks": [75000, 150000],
  "reconTransport": 3000,
  "localMiles": 250,
  "localFactor": 1.05,
  "farFactor": 0.9,
  "minYear": 2015,
  "maxMiles": 60000,
  "minPrice": 60000,
  "makes": ["Porsche", "Ferrari", "Lamborghini", "McLaren", "Mercedes-AMG", "BMW M", "Audi RS"],
  "relistDays": 14
}'::jsonb);

create table source_health (
  source text primary key check (source in ('facebook', 'craigslist')),
  last_ok_at timestamptz,
  last_error text,
  paused boolean not null default false,
  alerted boolean not null default false
);

-- Row level security: signed-in users get full access; anon gets nothing.
-- The Worker uses the service role, which bypasses RLS.
alter table cars enable row level security;
alter table posts enable row level security;
alter table price_history enable row level security;
alter table valuations enable row level security;
alter table outcomes enable row level security;
alter table settings enable row level security;
alter table source_health enable row level security;

create policy cars_authenticated on cars for all to authenticated using (true) with check (true);
create policy posts_authenticated on posts for all to authenticated using (true) with check (true);
create policy price_history_authenticated on price_history for all to authenticated using (true) with check (true);
create policy valuations_authenticated on valuations for all to authenticated using (true) with check (true);
create policy outcomes_authenticated on outcomes for all to authenticated using (true) with check (true);
create policy settings_authenticated on settings for all to authenticated using (true) with check (true);
create policy source_health_authenticated on source_health for all to authenticated using (true) with check (true);
