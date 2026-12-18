import { useEffect, useState } from 'react'
import type { Api } from './api'
import type { Auth } from './auth'
import { useRoute, type Route } from './route'
import { SignIn } from './SignIn'
import { Loading } from './Status'
import { CarDetail } from './tabs/CarDetail'
import { CarsTab } from './tabs/CarsTab'
import { HealthTab } from './tabs/HealthTab'
import { SettingsTab } from './tabs/SettingsTab'
import { VinTab } from './tabs/VinTab'

const TABS: { tab: Exclude<Route['tab'], 'car'>; label: string }[] = [
  { tab: 'deals', label: 'Deals' },
  { tab: 'vin', label: 'Get the VIN' },
  { tab: 'review', label: 'Review' },
  { tab: 'all', label: 'All seen' },
  { tab: 'settings', label: 'Settings' },
  { tab: 'health', label: 'Health' },
]

function Page({ route, api }: { route: Route; api: Api }) {
  switch (route.tab) {
    case 'deals':
    case 'review':
    case 'all':
      return <CarsTab key={route.tab} api={api} tab={route.tab} />
    case 'vin':
      return <VinTab api={api} />
    case 'settings':
      return <SettingsTab api={api} />
    case 'health':
      return <HealthTab api={api} />
    case 'car':
      return <CarDetail key={route.id} api={api} id={route.id} />
  }
}

export function App({ auth, api }: { auth: Auth; api: Api }) {
  const route = useRoute()
  const [email, setEmail] = useState<string | null | undefined>(undefined) // undefined = still checking

  useEffect(() => {
    let live = true
    auth.currentEmail().then((e) => live && setEmail(e), () => live && setEmail(null))
    const off = auth.onChange((e) => live && setEmail(e))
    return () => {
      live = false
      off()
    }
  }, [auth])

  if (email === undefined) return <Loading what="your session" />
  if (email === null) return <SignIn auth={auth} />

  return (
    <>
      <header className="top">
        <div className="top-bar">
          <a className="wordmark" href="#/deals">
            <span>Hendrick</span> Private sourcing
          </a>
          <button type="button" className="signout" onClick={() => auth.signOut()}>
            Sign out
          </button>
        </div>
        <nav className="tabs" aria-label="Sections">
          {TABS.map((t) => (
            <a key={t.tab} href={`#/${t.tab}`} aria-current={route.tab === t.tab ? 'page' : undefined}>
              {t.label}
            </a>
          ))}
        </nav>
      </header>
      <main className="main">
        <Page route={route} api={api} />
      </main>
    </>
  )
}
