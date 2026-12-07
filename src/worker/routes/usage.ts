import { Hono } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { usageSnapshot } from '../limits'

/**
 * `GET /api/usage` — what this workspace has used against its free-plan caps.
 * Every member may see it: the numbers explain why a save was refused, and there
 * is no billing or personal data in them.
 */
export const usage = new Hono<AppContext>()

usage.get('/', async (c) => privateJson(c, await usageSnapshot(c.get('db'), c.get('workspace').id)))
