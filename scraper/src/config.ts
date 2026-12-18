import os from 'node:os'
import path from 'node:path'

export type Config = {
  ingestUrl: string
  ingestKey: string
  dataDir: string
  profileDir: string
  queueFile: string
  seenFile: string
  logDir: string
  /** Marketplace location URL the searches start from (picked in the browser: Wilmington, NC, widest radius). */
  fbMarketplaceBase: string
  /** Search radius in km sent to Facebook Marketplace (default 805 = 500 miles, the largest option). */
  fbRadiusKm: number
}

export const DEFAULT_FB_MARKETPLACE_BASE = 'https://www.facebook.com/marketplace/wilmington'

export const DEFAULT_FB_RADIUS_KM = 805

/** Settings from scraper/.env. DATA_DIR defaults to %LOCALAPPDATA%\sourcing on Windows, ~/.sourcing elsewhere. */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): Config {
  const dataDir =
    env.DATA_DIR?.trim() ||
    (platform === 'win32'
      ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'sourcing')
      : path.join(home, '.sourcing'))
  return {
    ingestUrl: (env.INGEST_URL ?? '').trim(),
    ingestKey: (env.INGEST_KEY ?? '').trim(),
    dataDir,
    profileDir: path.join(dataDir, 'profile'),
    queueFile: path.join(dataDir, 'queue.json'),
    seenFile: path.join(dataDir, 'seen.json'),
    logDir: path.join(dataDir, 'logs'),
    fbRadiusKm: parseRadius(env.FB_RADIUS_KM),
    fbMarketplaceBase: (env.FB_MARKETPLACE_BASE ?? '').trim().replace(/\/+$/, '') || DEFAULT_FB_MARKETPLACE_BASE,
  }
}

function parseRadius(raw: string | undefined): number {
  const n = Number((raw ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_FB_RADIUS_KM
}
