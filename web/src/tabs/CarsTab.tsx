import { useEffect, useState } from 'react'
import type { Api } from '../api'
import { CarCard } from '../CarCard'
import { Empty, LoadError, Loading } from '../Status'
import type { CarTab } from '../types'
import { useLoad } from '../useLoad'

const EMPTY: Record<Exclude<CarTab, 'needs_vin'>, { title: string; text: string }> = {
  deals: { title: 'No deals right now', text: 'Cars that clear the deal rules with a high-confidence value show up here and on your phone.' },
  review: { title: 'Nothing to review', text: 'Cars with a low-confidence value land here and in the daily digest.' },
  all: { title: 'No cars found', text: 'Every car the scraper has seen shows up here. Try a different search.' },
}

/** Deals, Review and All seen: the same card list. All seen adds a search box. */
export function CarsTab({ api, tab }: { api: Api; tab: Exclude<CarTab, 'needs_vin'> }) {
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setQ(query), 300)
    return () => clearTimeout(t)
  }, [query])

  const { data, error, loading, reload } = useLoad(() => api.listCars(tab, q), `${tab}|${q}`)

  return (
    <section className="tab">
      {tab === 'all' && (
        <div className="search">
          <label htmlFor="search">Search</label>
          <input
            id="search"
            type="search"
            placeholder="Make, model or VIN"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      {loading && !data ? (
        <Loading what="cars" />
      ) : error ? (
        <LoadError message={error} onRetry={reload} />
      ) : !data || data.length === 0 ? (
        <Empty title={EMPTY[tab].title}>{EMPTY[tab].text}</Empty>
      ) : (
        <div className="cars">
          {data.map((car) => (
            <CarCard key={car.id} car={car} api={api} />
          ))}
        </div>
      )}
    </section>
  )
}
