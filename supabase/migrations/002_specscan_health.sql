-- The Worker records SpecScan key problems in source_health under source 'specscan'.
alter table source_health drop constraint source_health_source_check;
alter table source_health
  add constraint source_health_source_check check (source in ('facebook', 'craigslist', 'specscan'));
