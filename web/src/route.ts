import { useEffect, useState } from 'react'

export type Route =
  | { tab: 'deals' | 'vin' | 'review' | 'all' | 'settings' | 'health' }
  | { tab: 'car'; id: string }

const TABS = ['deals', 'vin', 'review', 'all', 'settings', 'health'] as const

export function parseHash(hash: string): Route {
  const path = hash.replace(/^#\/?/, '')
  const car = /^car\/(.+)$/.exec(path)
  if (car) return { tab: 'car', id: decodeURIComponent(car[1]) }
  const tab = TABS.find((t) => t === path)
  return { tab: tab ?? 'deals' }
}

/** The current route, following hash changes. */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash))
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash))
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
