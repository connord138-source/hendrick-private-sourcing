import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createApi } from './api'
import { App } from './App'
import { supabaseAuth } from './auth'
import './styles.css'

const env = import.meta.env
const auth = supabaseAuth(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY)
const api = createApi({ baseUrl: env.VITE_API_URL, getToken: auth.getToken })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App auth={auth} api={api} />
  </StrictMode>,
)
