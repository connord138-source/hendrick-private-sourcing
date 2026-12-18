export type Env = {
  SPECSCAN_URL: string
  SPECSCAN_PARTNER_KEY: string
  INGEST_KEY: string
  SUPABASE_URL: string
  SUPABASE_SERVICE_KEY: string
  PUSHOVER_TOKEN: string
  PUSHOVER_USER: string
  /** Base URL of the web page, no trailing slash, e.g. https://sourcing.pages.dev */
  PAGE_URL: string
  /** Supabase anon (publishable) key; the Worker uses it only to check page sign-ins. */
  SUPABASE_ANON_KEY: string
  /** Comma-separated emails allowed to use the page API (case-insensitive). */
  ALLOWED_EMAILS: string
}
