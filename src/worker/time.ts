/**
 * Calendar math in the workspace's timezone.
 *
 * Deal `close_date` values are date-only strings (`YYYY-MM-DD`), so "won this
 * month" is a question about the workspace's calendar, not the Worker's clock
 * (Workers always run in UTC). Everything here is derived with Intl so no
 * timezone database is bundled and DST transitions stay correct.
 */

const formatters = new Map<string, Intl.DateTimeFormat>()

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false
  try {
    formatterFor(timeZone).format(new Date())
    return true
  } catch {
    return false
  }
}

function partsInZone(ms: number, timeZone: string): ZonedParts {
  const values: Record<string, number> = {}
  for (const part of formatterFor(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value)
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    // Some engines render midnight as 24:00 for hour12: false.
    hour: values.hour === 24 ? 0 : values.hour,
    minute: values.minute,
    second: values.second,
  }
}

/** How far the zone's wall clock is ahead of UTC at that instant, in ms. */
function offsetMs(ms: number, timeZone: string): number {
  const p = partsInZone(ms, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms
}

/** The UTC instant of a wall-clock time in `timeZone`. */
function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const wallClock = Date.UTC(year, month - 1, day, hour, minute, second)
  // Two passes: the first offset is a guess near a DST edge, the second settles it.
  const first = wallClock - offsetMs(wallClock, timeZone)
  return wallClock - offsetMs(first, timeZone)
}

/** `YYYY-MM-DD` for the workspace's current date. */
export function dateKeyInZone(ms: number, timeZone: string): string {
  const p = partsInZone(ms, timeZone)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** `YYYY-MM` for the workspace's current month. */
export function monthKeyInZone(ms: number, timeZone: string): string {
  return dateKeyInZone(ms, timeZone).slice(0, 7)
}

/** The UTC instant of the first moment of the workspace's current month. */
export function startOfMonthUtc(ms: number, timeZone: string): number {
  const p = partsInZone(ms, timeZone)
  return zonedTimeToUtc(p.year, p.month, 1, 0, 0, 0, timeZone)
}

/** The month key `count - 1` months before `monthKey`, ascending list ending at it. */
export function recentMonthKeys(monthKey: string, count: number): string[] {
  const [year, month] = monthKey.split('-').map(Number)
  const keys: string[] = []
  for (let index = count - 1; index >= 0; index -= 1) {
    const date = new Date(Date.UTC(year, month - 1 - index, 1))
    keys.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return keys
}

/** Short month name for a `YYYY-MM` key, with no dependence on the server's zone. */
export function monthLabel(monthKey: string): string {
  const [, month] = monthKey.split('-').map(Number)
  return new Date(Date.UTC(2020, month - 1, 1)).toLocaleString('en', { month: 'short', timeZone: 'UTC' })
}

/** The timezone a fresh workspace starts with, as reported by the runtime. */
export function runtimeTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return zone && isValidTimeZone(zone) ? zone : 'UTC'
  } catch {
    return 'UTC'
  }
}
