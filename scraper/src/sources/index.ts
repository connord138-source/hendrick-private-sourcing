import { craigslistSource } from './craigslist'
import { facebookSource } from './facebook'
import type { Source } from './types'

export type { LoginState, Page, Source, SourceContext, SourceName } from './types'
export { LoginStateError } from './types'

/** Every source the runner drives. Facebook and Craigslist register here. */
export const sources: Source[] = [facebookSource, craigslistSource]
