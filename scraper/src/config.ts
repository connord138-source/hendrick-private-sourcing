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
}

export const DEFAULT_FB_MARKETPLACE_BASE = 'https://www.facebook.com/marketplace/wilmington'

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
    fbMarketplaceBase: (env.FB_MARKETPLACE_BASE ?? '').trim().replace(/\/+$/, '') || DEFAULT_FB_MARKETPLACE_BASE,
  }
}
