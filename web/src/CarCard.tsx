import type { Api } from './api'
import { ago, CONFIDENCE_TEXT, carTitle, miles, money, safeHref, SOURCE_NAME } from './format'
import { OutcomeControl } from './OutcomeControl'
import type { CarView } from './types'

function badges(car: CarView): string[] {
  const out: string[] = []
  if (car.last_event === 'new') out.push('New')
  if (car.last_event === 'relist') out.push('Relist')
  if (car.last_event === 'price_drop') out.push('Price drop')
  if (car.title_status === 'unknown') out.push('Title not stated')
  if (car.distance_miles === null) out.push('Distance unknown')
  return out
}

/** Asking against max buy: the number Connor acts on. */
function PriceSpread({ car }: { car: CarView }) {
  const maxBuy = car.valuation?.max_buy ?? null
  const gap = car.asking !== null && maxBuy !== null ? maxBuy - car.asking : null
  return (
    <div className="spread">
      <div className="spread-figure">
        <span className="spread-label">Asking</span>
        <span className="spread-value">{money(car.asking)}</span>
      </div>
      <div className="spread-figure spread-max">
        <span className="spread-label">Max buy</span>
        <span className="spread-value">{money(maxBuy)}</span>
      </div>
      {gap !== null && (
        <p className={gap >= 0 ? 'spread-gap is-under' : 'spread-gap is-over'}>
          {gap >= 0 ? `${money(gap)} under max buy` : `${money(-gap)} over max buy`}
        </p>
      )}
    </div>
  )
}

/** "View on …" links for the car's posts, skipping any URL that is not http(s). */
export function postLinks(car: CarView): { href: string; label: string }[] {
  return car.posts.flatMap((p) => {
    const href = safeHref(p.url)
    return href ? [{ href, label: `View on ${SOURCE_NAME[p.source]}` }] : []
  })
}

export function CarCard({ car, api }: { car: CarView; api: Api }) {
  const title = carTitle(car)
  const photo = car.posts.flatMap((p) => p.photo_urls).map(safeHref).find(Boolean)
  const listed = car.posts.length ? car.posts[0].first_seen_at : car.first_seen_at
  const sources = [...new Set(car.posts.map((p) => SOURCE_NAME[p.source]))]
  const v = car.valuation
  const titleId = `car-title-${car.id}`
  const specscan = safeHref(v?.specscan_url)
  const links = [
    ...postLinks(car),
    ...(specscan ? [{ href: specscan, label: 'SpecScan report' }] : []),
  ]

  return (
    <article className="car" aria-labelledby={titleId}>
      <div className="car-photo">
        {photo ? <img src={photo} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span>No photo</span>}
      </div>
      <div className="car-body">
        <header className="car-head">
          <h2 id={titleId}>{title}</h2>
          <ul className="badges" aria-label="Flags">
            {badges(car).map((b) => (
              <li key={b} className={`badge badge-${b.toLowerCase().replace(/\s+/g, '-')}`}>
                {b}
              </li>
            ))}
          </ul>
        </header>
        <PriceSpread car={car} />
        <dl className="facts">
          <div>
            <dt>Mileage</dt>
            <dd>{miles(car.mileage)}</dd>
          </div>
          <div>
            <dt>Value</dt>
            <dd>
              {v ? (
                <>
                  {money(v.market_value)} <span className={`conf conf-${v.confidence}`}>{CONFIDENCE_TEXT[v.confidence]}</span>
                </>
              ) : (
                'Not valued yet'
              )}
            </dd>
          </div>
          <div>
            <dt>Distance</dt>
            <dd>{car.distance_miles === null ? 'distance unknown' : `${Math.round(car.distance_miles)} mi`}</dd>
          </div>
          <div>
            <dt>Listed</dt>
            <dd>
              <time dateTime={listed}>{ago(listed)}</time> on {sources.join(' and ') || '—'}
            </dd>
          </div>
        </dl>
        <p className="links">
          {links.map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noopener">
              {l.label}
            </a>
          ))}
        </p>
        <OutcomeControl car={car} api={api} />
      </div>
    </article>
  )
}
