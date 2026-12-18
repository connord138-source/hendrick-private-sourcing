import type { Api } from '../api'
import { CarCard } from '../CarCard'
import { Empty, LoadError, Loading } from '../Status'
import { useLoad } from '../useLoad'

/** #/car/:id, the page a push alert opens. */
export function CarDetail({ api, id }: { api: Api; id: string }) {
  const { data, error, loading, reload } = useLoad(() => api.listCars('all'), `car|${id}`)
  const car = data?.find((c) => c.id === id)
  return (
    <section className="tab">
      <p>
        <a href="#/deals" className="back">
          Back to deals
        </a>
      </p>
      {loading && !data ? (
        <Loading what="the car" />
      ) : error ? (
        <LoadError message={error} onRetry={reload} />
      ) : car ? (
        <div className="cars">
          <CarCard car={car} api={api} />
        </div>
      ) : (
        <Empty title="This car isn't in the list">It may be older than the newest 200 cars. Try All seen and search for it.</Empty>
      )}
    </section>
  )
}
