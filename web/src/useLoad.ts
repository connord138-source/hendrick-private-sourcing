import { useCallback, useEffect, useState } from 'react'
import { errorText } from './api'

/** Runs `load` when `key` changes; keeps the latest answer, error text and loading flag. */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    load().then(
      (d) => live && (setData(d), setLoading(false)),
      (e) => live && (setError(errorText(e)), setLoading(false)),
    )
    return () => {
      live = false
    }
  }, [key, nonce])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return { data, setData, error, loading, reload }
}
