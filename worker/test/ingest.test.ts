import { describe, it, expect, vi } from 'vitest'
import { handleIngest } from '../src/ingest'
import { valuatePending } from '../src/valuate'
import { memoryStore } from '../src/store'
import { env, fetchSeq, ingestRequest, later, listing, NOW, reply, specscanOk, VIN1, VIN2 } from './helpers'

const DAY = 24 * 60

async function ingest(store: ReturnType<typeof memoryStore>, listings: unknown[], now = NOW, notify = vi.fn(async () => {})) {
  const res = await handleIngest(ingestRequest(listings), env, store, now, { notify })
  return { res, body: (await res.json()) as any, notify }
}

describe('POST /ingest auth and shape', () => {
  it('rejects a missing or wrong ingest key with 401', async () => {
    const store = memoryStore()
    expect((await handleIngest(ingestRequest([listing()], null), env, store, NOW)).status).toBe(401)
    expect((await handleIngest(ingestRequest([listing()], 'wrong'), env, store, NOW)).status).toBe(401)
    expect(store.tables.cars).toHaveLength(0)
  })

  it('rejects bad JSON or a missing listings array with 400', async () => {
    const store = memoryStore()
    expect((await handleIngest(ingestRequest(null, env.INGEST_KEY, '{nope'), env, store, NOW)).status).toBe(400)
    expect((await handleIngest(ingestRequest(null, env.INGEST_KEY, '{"x":1}'), env, store, NOW)).status).toBe(400)
  })

  it('counts skipped listings by reason', async () => {
    const store = memoryStore()
    const { res, body } = await ingest(store, [
      listing({ sourceId: 'a' }),
      listing({ sourceId: 'b', sellerType: 'dealer' }),
      listing({ sourceId: 'c', sellerType: 'dealer' }),
      listing({ sourceId: 'd', title: '2019 Honda Civic' }),
      listing({ sourceId: 'e', priceText: '$40,000' }),
      { nonsense: true },
    ])
    expect(res.status).toBe(200)
    expect(body.accepted).toBe(1)
    expect(body.skipped).toEqual(
      expect.arrayContaining([
        { reason: 'dealer', count: 2 },
        { reason: 'make', count: 1 },
        { reason: 'price', count: 1 },
        { reason: 'invalid', count: 1 },
      ]),
    )
    expect(body.skipped).toHaveLength(4)
  })

  it('returns one result per listing, in order, with status and skip reason', async () => {
    const store = memoryStore()
    const { body } = await ingest(store, [
      listing({ sourceId: 'a' }),
      listing({ sourceId: 'b', sellerType: 'dealer' }),
      { nonsense: true },
      listing({ source: 'craigslist', sourceId: 'c', priceText: '$40,000' }),
    ])
    expect(body.results).toEqual([
      { source: 'facebook', sourceId: 'a', status: 'accepted' },
      { source: 'facebook', sourceId: 'b', status: 'skipped', reason: 'dealer' },
      { source: '', sourceId: '', status: 'skipped', reason: 'invalid' },
      { source: 'craigslist', sourceId: 'c', status: 'skipped', reason: 'price' },
    ])
    expect(body.accepted).toBe(1)
  })

  it('skips a listing whose url is not http(s) as bad_url', async () => {
    const store = memoryStore()
    const { body } = await ingest(store, [
      listing({ sourceId: 'js', url: 'javascript:alert(1)' }),
      listing({ sourceId: 'data', url: 'data:text/html,x' }),
      listing({ sourceId: 'junk', url: 'not a url' }),
      listing({ sourceId: 'ok', url: 'https://www.facebook.com/marketplace/item/1' }),
    ])
    expect(body.accepted).toBe(1)
    expect(body.skipped).toEqual([{ reason: 'bad_url', count: 3 }])
    expect(store.tables.posts.map((p: { url: string }) => p.url)).toEqual(['https://www.facebook.com/marketplace/item/1'])
  })
})

describe('POST /ingest pipeline', () => {
  it('a listing without a VIN goes to needs_vin and is never sent to SpecScan', async () => {
    const store = memoryStore()
    await ingest(store, [listing()])
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.cars[0]).toMatchObject({
      vin: null, status: 'needs_vin', year: 2019, make: 'Porsche', model: '911', mileage: 14000,
      distance_miles: 139, title_status: 'clean', last_event: 'new', last_event_at: NOW,
      fuzzy_key: '2019|porsche|911|14',
    })
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, later(5), { fetchFn })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('a listing without mileage goes to needs_vin', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ description: `VIN ${VIN1}` })])
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, mileage: null, status: 'needs_vin' })
  })

  it('a listing with VIN and mileage goes to pending_value and records its price', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ description: `Clean title, 14,000 miles, VIN ${VIN1.toLowerCase()}` })])
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, status: 'pending_value' })
    expect(store.tables.posts).toHaveLength(1)
    expect(store.tables.posts[0]).toMatchObject({ source: 'facebook', source_id: 'fb-1', price: 160000 })
    expect(store.tables.price_history).toEqual([{ post_id: store.tables.posts[0].id, price: 160000, seen_at: NOW }])
  })

  it('same car from Craigslist after Facebook: one car, two posts, one alert (Review Focus 4)', async () => {
    const store = memoryStore()
    const notify = vi.fn(async () => {})
    const fb = listing({ description: `Clean title, 14,000 miles, VIN ${VIN1}` })
    await ingest(store, [fb], NOW, notify)
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, later(5), { fetchFn, notify })
    expect(store.tables.cars[0]).toMatchObject({ status: 'valued', alert: 'push' })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(store.tables.cars[0].id, 'new')

    // Craigslist post of the same car, no VIN, 300 miles further on the odometer, similar price
    // (under $500 cheaper: a bigger gap would lower asking enough to be a price drop, F8).
    const cl = listing({
      source: 'craigslist', sourceId: 'cl-9', url: 'https://cl/9', title: '2019 Porsche 911 GT3 Touring',
      description: '14,300 miles', priceText: '$159,600', locationText: 'Wilmington, NC',
    })
    await ingest(store, [cl], later(60), notify)
    await ingest(store, [fb, cl], later(120), notify)
    await valuatePending(store, env, later(125), { fetchFn, notify })

    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.posts).toHaveLength(2)
    expect(store.tables.cars[0]).toMatchObject({ distance_miles: 5, vin: VIN1, status: 'valued' })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('a VIN-less Facebook post then the same car on Craigslist with a VIN: one car that gains the VIN', async () => {
    const store = memoryStore()
    await ingest(store, [listing()])
    expect(store.tables.cars[0].status).toBe('needs_vin')
    await ingest(store, [listing({ source: 'craigslist', sourceId: 'cl-1', description: `14,100 miles. VIN ${VIN1}` })], later(30))
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.posts).toHaveLength(2)
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, status: 'pending_value' })
  })

  it('two different VINs never merge, even with matching year/model/mileage', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ description: `14,000 miles VIN ${VIN1}` })])
    await ingest(store, [listing({ source: 'craigslist', sourceId: 'cl-2', description: `14,000 miles VIN ${VIN2}` })])
    expect(store.tables.cars).toHaveLength(2)
  })

  it('a missing mileage is filled from a later post and the fuzzy key follows it', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ description: `VIN ${VIN1}` })])
    expect(store.tables.cars[0].fuzzy_key).toBe('2019|porsche|911|?')
    await ingest(store, [listing({ source: 'craigslist', sourceId: 'cl-3', description: `VIN ${VIN1}, 22,500 miles` })])
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.cars[0]).toMatchObject({ mileage: 22500, fuzzy_key: '2019|porsche|911|22', status: 'pending_value' })
  })

  it('the same post re-sent adds no price_history row and does not notify', async () => {
    const store = memoryStore()
    const notify = vi.fn(async () => {})
    const fb = listing({ description: `14,000 miles VIN ${VIN1}` })
    await ingest(store, [fb], NOW, notify)
    await valuatePending(store, env, later(5), { fetchFn: fetchSeq(() => reply(specscanOk())), notify })
    expect(notify).toHaveBeenCalledTimes(1)
    await ingest(store, [fb], later(60), notify)
    await ingest(store, [fb], later(120), notify)
    expect(store.tables.price_history).toHaveLength(1)
    expect(store.tables.posts[0].last_seen_at).toBe(later(120))
    expect(store.tables.cars[0].last_seen_at).toBe(later(120))
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('a card-level re-report keeps the stored description, location and photos, and updates the price', async () => {
    const store = memoryStore()
    const photos = ['https://scontent.example/1.jpg', 'https://scontent.example/2.jpg', 'https://scontent.example/3.jpg']
    const detail = listing({
      title: '2019 Porsche 911 GT3 Touring', description: `Clean title, VIN ${VIN1}`, mileageText: 'Driven 14,000 miles',
      priceText: '$160,000', locationText: 'Raleigh, NC', photoUrls: photos,
    })
    await ingest(store, [detail])
    const card = listing({
      title: '2019 Porsche 911 GT3', description: '', mileageText: '14K miles', priceText: '$150,000', locationText: '',
      photoUrls: ['https://scontent.example/thumb.jpg'], sellerType: 'unknown',
    })
    await ingest(store, [card], later(60))

    expect(store.tables.posts).toHaveLength(1)
    expect(store.tables.posts[0]).toMatchObject({
      title: '2019 Porsche 911 GT3', description: `Clean title, VIN ${VIN1}`, location_text: 'Raleigh, NC',
      photo_urls: photos, price: 150000, last_seen_at: later(60),
    })
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, mileage: 14000, title_status: 'clean' })
  })

  it('a re-report with real new text and more photos does replace them', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ description: `VIN ${VIN1}, 14,000 miles`, photoUrls: ['https://x.example/1.jpg'] })])
    await ingest(store, [listing({ description: `VIN ${VIN1}, 14,000 miles. New tires.`, photoUrls: ['https://x.example/1.jpg', 'https://x.example/2.jpg'] })], later(60))
    expect(store.tables.posts[0]).toMatchObject({ description: `VIN ${VIN1}, 14,000 miles. New tires.`, photo_urls: ['https://x.example/1.jpg', 'https://x.example/2.jpg'] })
  })

  it('a price drop that turns no_deal into push notifies once with price_drop and calls no SpecScan', async () => {
    const store = memoryStore()
    const notify = vi.fn(async () => {})
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    const fb = listing({ description: `14,000 miles VIN ${VIN1}`, priceText: '$175,000' })
    await ingest(store, [fb], NOW, notify)
    await valuatePending(store, env, later(5), { fetchFn, notify })
    // value 180,000 → max buy 159,000 → local limit 166,950
    expect(store.tables.cars[0]).toMatchObject({ status: 'valued', alert: 'no_deal' })
    expect(notify).not.toHaveBeenCalled()

    await ingest(store, [{ ...fb, priceText: '$165,000' }], later(60), notify)
    expect(store.tables.cars[0]).toMatchObject({ alert: 'push', last_event: 'price_drop', last_event_at: later(60) })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(store.tables.cars[0].id, 'price_drop')
    expect(store.tables.price_history.map((r) => r.price)).toEqual([175000, 165000])
    expect(fetchFn).toHaveBeenCalledTimes(1)

    await ingest(store, [{ ...fb, priceText: '$165,000' }], later(90), notify)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('a drop under $500 is not a price drop', async () => {
    const store = memoryStore()
    const fb = listing({ description: `14,000 miles VIN ${VIN1}` })
    await ingest(store, [fb])
    await ingest(store, [{ ...fb, priceText: '$159,700' }], later(60))
    expect(store.tables.cars[0].last_event).toBe('new')
    expect(store.tables.price_history).toHaveLength(2)
  })

  it('a car seen again after ≥ 14 days absent is a relist', async () => {
    const store = memoryStore()
    const fb = listing({ description: `14,000 miles VIN ${VIN1}` })
    await ingest(store, [fb])
    await ingest(store, [fb], later(13 * DAY))
    expect(store.tables.cars[0]).toMatchObject({ is_relist: false, last_event: 'new' })
    await ingest(store, [fb], later(27 * DAY + 1))
    expect(store.tables.cars[0]).toMatchObject({ is_relist: true, last_event: 'relist', last_event_at: later(27 * DAY + 1) })
  })

  it('F2: an accepted post whose make is only in its description stays accepted on a card re-send with empty text', async () => {
    const store = memoryStore()
    const detail = listing({
      title: 'Weekend car, must see', description: `2019 Porsche 911 GT3. Clean title, 14,000 miles, VIN ${VIN1}`,
      mileageText: '', priceText: '$160,000', locationText: 'Raleigh, NC',
    })
    expect((await ingest(store, [detail])).body.results[0].status).toBe('accepted')
    const card = listing({ title: 'Weekend car, must see', description: '', mileageText: '', priceText: '$150,000', locationText: '', sellerType: 'unknown' })
    const { body } = await ingest(store, [card], later(60))
    expect(body.results).toEqual([{ source: 'facebook', sourceId: 'fb-1', status: 'accepted' }])
    expect(store.tables.posts).toHaveLength(1)
    expect(store.tables.posts[0]).toMatchObject({ price: 150000, last_seen_at: later(60), location_text: 'Raleigh, NC' })
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, mileage: 14000 })
  })

  it('F3: a re-send without a price keeps the stored price and adds no price_history row', async () => {
    const store = memoryStore()
    const fb = listing({ description: `14,000 miles VIN ${VIN1}` })
    await ingest(store, [fb])
    await ingest(store, [{ ...fb, priceText: '' }], later(60))
    expect(store.tables.posts[0]).toMatchObject({ price: 160000, last_seen_at: later(60) })
    expect(store.tables.price_history).toEqual([{ post_id: store.tables.posts[0].id, price: 160000, seen_at: NOW }])
  })

  it('F6: VIN and mileage but no price → status new, not valued; a later price promotes it to pending_value', async () => {
    const store = memoryStore()
    const fb = listing({ description: `14,000 miles VIN ${VIN1}`, priceText: '' })
    await ingest(store, [fb])
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, mileage: 14000, status: 'new' })
    const fetchFn = fetchSeq(() => reply(specscanOk()))
    await valuatePending(store, env, later(5), { fetchFn })
    expect(fetchFn).not.toHaveBeenCalled()

    await ingest(store, [fb], later(30))
    expect(store.tables.cars[0].status).toBe('new')
    await ingest(store, [{ ...fb, priceText: '$160,000' }], later(60))
    expect(store.tables.cars[0].status).toBe('pending_value')
  })

  it('F6: a price-less needs_vin car that gains a VIN goes to new, not pending_value', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ priceText: '' })])
    expect(store.tables.cars[0].status).toBe('needs_vin')
    await ingest(store, [listing({ source: 'craigslist', sourceId: 'cl-1', priceText: '', description: `14,100 miles. VIN ${VIN1}` })], later(30))
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.cars[0]).toMatchObject({ vin: VIN1, status: 'new' })
  })

  it('F8: a cheaper second post that lowers asking by ≥ $500 is a price drop and re-runs the alert', async () => {
    const store = memoryStore()
    const notify = vi.fn(async () => {})
    await ingest(store, [listing({ description: `14,000 miles VIN ${VIN1}`, priceText: '$175,000' })], NOW, notify)
    await valuatePending(store, env, later(5), { fetchFn: fetchSeq(() => reply(specscanOk())), notify })
    expect(store.tables.cars[0]).toMatchObject({ status: 'valued', alert: 'no_deal' })

    const cl = listing({ source: 'craigslist', sourceId: 'cl-1', url: 'https://cl/1', description: `14,000 miles VIN ${VIN1}`, priceText: '$165,000' })
    await ingest(store, [cl], later(60), notify)
    expect(store.tables.cars).toHaveLength(1)
    expect(store.tables.cars[0]).toMatchObject({ alert: 'push', last_event: 'price_drop', last_event_at: later(60) })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(store.tables.cars[0].id, 'price_drop')
  })

  it('F8: a second post under $500 cheaper is not a price drop', async () => {
    const store = memoryStore()
    await ingest(store, [listing({ description: `14,000 miles VIN ${VIN1}` })])
    await ingest(store, [listing({ source: 'craigslist', sourceId: 'cl-1', description: `14,000 miles VIN ${VIN1}`, priceText: '$159,600' })], later(60))
    expect(store.tables.cars[0].last_event).toBe('new')
  })

  it('a relist of a valued push car alerts again', async () => {
    const store = memoryStore()
    const notify = vi.fn(async () => {})
    const fb = listing({ description: `14,000 miles VIN ${VIN1}` })
    await ingest(store, [fb], NOW, notify)
    await valuatePending(store, env, later(5), { fetchFn: fetchSeq(() => reply(specscanOk())), notify })
    store.tables.cars[0].alerted_at = later(6) // Task 8's sender stamps this
    await ingest(store, [fb], later(20 * DAY), notify)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(notify).toHaveBeenLastCalledWith(store.tables.cars[0].id, 'relist')
  })
})
