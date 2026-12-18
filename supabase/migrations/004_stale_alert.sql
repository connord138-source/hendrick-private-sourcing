-- Safe to run more than once.
-- Staleness alerts: the Worker's 5-minute cron pushes once when Facebook or Craigslist has not
-- reported ok for 3 hours. stale_alerted is set after that push is sent and cleared when the
-- source next reports ok.
alter table source_health add column if not exists stale_alerted boolean not null default false;

-- The check reads these rows; make sure they exist even before the scraper's first report.
insert into source_health (source) values ('facebook'), ('craigslist') on conflict (source) do nothing;
