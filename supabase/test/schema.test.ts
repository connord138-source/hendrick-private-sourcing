import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@sourcing/shared'

// Every migration in the folder, in file-name order (001, 002, 003, …).
const DIR = fileURLToPath(new URL('../migrations/', import.meta.url))
const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
const migrations = MIGRATIONS.map((f) => readFileSync(DIR + f, 'utf8'))

// Roles and the auth schema are provided by Supabase; stub them here.
const preamble = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
`

const TABLES = ['cars', 'posts', 'price_history', 'valuations', 'outcomes', 'settings', 'source_health']

let db: PGlite

beforeEach(async () => {
  db = new PGlite()
  await db.exec(preamble)
  for (const m of migrations) await db.exec(m)
})

async function insertCar(vin: string | null, fuzzyKey = '2020|porsche|911|20', status = 'new') {
  const r = await db.query<{ id: string }>(
    `insert into cars (vin, fuzzy_key, make, status) values ($1, $2, 'Porsche', $3) returning id`,
    [vin, fuzzyKey, status],
  )
  return r.rows[0].id
}

async function insertPost(carId: string, source: string, sourceId: string) {
  await db.query(
    `insert into posts (car_id, source, source_id, url) values ($1, $2, $3, 'http://x')`,
    [carId, source, sourceId],
  )
}

describe('schema', () => {
  it('rejects two posts with the same (source, source_id)', async () => {
    const car = await insertCar(null)
    await insertPost(car, 'facebook', 'abc')
    await expect(insertPost(car, 'facebook', 'abc')).rejects.toThrow()
    await insertPost(car, 'craigslist', 'abc')
  })

  it('seeds settings row 1 with localMiles = 250', async () => {
    const r = await db.query<{ data: { localMiles: number } }>('select data from settings where id = 1')
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0].data.localMiles).toBe(250)
  })

  it('seeds settings equal to DEFAULT_SETTINGS', async () => {
    const r = await db.query<{ data: unknown }>('select data from settings where id = 1')
    expect(r.rows[0].data).toEqual(DEFAULT_SETTINGS)
  })

  it('rejects two cars with the same non-null VIN', async () => {
    await insertCar('WP0AB2A99LS123456', 'a')
    await expect(insertCar('WP0AB2A99LS123456', 'b')).rejects.toThrow()
  })

  it('allows two cars with null VINs and the same fuzzy_key', async () => {
    await insertCar(null, '2020|porsche|911|20')
    await insertCar(null, '2020|porsche|911|20')
    const r = await db.query<{ n: number }>('select count(*)::int as n from cars')
    expect(r.rows[0].n).toBe(2)
  })

  it('rejects a bad cars.status', async () => {
    await expect(insertCar(null, 'k', 'bogus')).rejects.toThrow()
  })

  it('source_health accepts facebook, craigslist and specscan, and rejects anything else', async () => {
    for (const source of ['facebook', 'craigslist', 'specscan']) {
      await db.query('insert into source_health (source) values ($1) on conflict (source) do nothing', [source])
    }
    await expect(db.query(`insert into source_health (source) values ('bogus')`)).rejects.toThrow()
  })

  it('enables RLS on all seven tables', async () => {
    const r = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class
       where relnamespace = 'public'::regnamespace and relname = any($1)`,
      [TABLES],
    )
    expect(r.rows.map((x) => x.relname).sort()).toEqual([...TABLES].sort())
    expect(r.rows.every((x) => x.relrowsecurity)).toBe(true)
  })

  it('runs all migrations in order, 004 included', () => {
    expect(MIGRATIONS.slice(0, 4)).toEqual(['001_init.sql', '002_specscan_health.sql', '003_lock_tables.sql', '004_stale_alert.sql'])
  })

  it('004 can be run again without error', async () => {
    const m004 = migrations[MIGRATIONS.indexOf('004_stale_alert.sql')]
    await db.exec(m004)
    const r = await db.query<{ n: number }>('select count(*)::int as n from source_health')
    expect(r.rows[0].n).toBe(2)
  })

  it('004: source_health has stale_alerted (not null, default false) and rows for facebook and craigslist', async () => {
    const r = await db.query<{ source: string; stale_alerted: boolean; last_ok_at: string | null }>(
      'select source, stale_alerted, last_ok_at from source_health order by source',
    )
    expect(r.rows).toEqual([
      { source: 'craigslist', stale_alerted: false, last_ok_at: null },
      { source: 'facebook', stale_alerted: false, last_ok_at: null },
    ])
    await db.query(`insert into source_health (source) values ('specscan')`)
    const s = await db.query<{ stale_alerted: boolean }>(`select stale_alerted from source_health where source = 'specscan'`)
    expect(s.rows[0].stale_alerted).toBe(false)
    await expect(db.query(`update source_health set stale_alerted = null where source = 'facebook'`)).rejects.toThrow()
  })

  it('leaves no RLS policies on the seven tables: only the service role can read or write', async () => {
    const r = await db.query<{ tablename: string; policyname: string }>(
      `select tablename, policyname from pg_policies where schemaname = 'public' and tablename = any($1)`,
      [TABLES],
    )
    expect(r.rows).toEqual([])
  })
})
