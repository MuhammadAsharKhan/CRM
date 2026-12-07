#!/usr/bin/env node
/**
 * Concurrency checks for Step 5 (safe Kanban ordering).
 *
 * Hits a running dev server, creates its own deals in the `lost` and `won`
 * stages, exercises simultaneous moves, then deletes everything it created.
 *
 *   npm run dev -- --port 5280 --strictPort
 *   node scripts/dev/kanban-concurrency.mjs
 */
const BASE = process.env.CRM_URL ?? 'http://localhost:5280'
const MARK = `CC-${Date.now().toString(36)}`

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function call(path, init) {
  const response = await fetch(`${BASE}/api${path}`, {
    // The worker rejects cross-origin mutations, so present as same-origin.
    headers: { 'content-type': 'application/json', origin: BASE, referer: `${BASE}/` },
    ...init,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  })
  let body = null
  try {
    body = await response.json()
  } catch {
    /* empty */
  }
  return { status: response.status, body }
}

const stageColumn = async (stage) => (await call(`/deals?stage=${stage}&limit=200`)).body.items
const getDeal = async (id) => (await call(`/deals/${id}`)).body.deal
const createDeal = async (title, stage) => (await call('/deals', { method: 'POST', json: { title, stage } })).body.deal
const move = (deal, stage, afterId, beforeId) =>
  call(`/deals/${deal.id}`, { method: 'PATCH', json: { stage, afterId, beforeId, version: deal.version } })
const ordered = (a, b) => (a.position < b.position ? [a, b] : [b, a])

const created = []

async function main() {
  const health = await call('/health')
  if (health.status !== 200) throw new Error(`dev server not reachable at ${BASE}`)

  // ---- fixture --------------------------------------------------------------
  const a = await createDeal(`${MARK} A`, 'lost')
  const b = await createDeal(`${MARK} B`, 'lost')
  const c = await createDeal(`${MARK} C`, 'lost')
  created.push(a, b, c)
  check('POST /deals returns a version token', typeof a.version === 'number', `version=${a.version}`)

  const board = await call('/deals?perStage=5')
  check('board payload carries version', typeof board.body.items[0]?.version === 'number')

  // New cards are created on top, so read the real order instead of assuming one.
  const startColumn = await stageColumn('lost')
  const mover = startColumn.find((d) => d.title === `${MARK} C`)
  const [above0, below0] = startColumn.filter((d) => d.id !== mover.id).slice(0, 2)

  const moved = await move(mover, 'lost', above0.id, below0.id)
  check('move between neighbours succeeds', moved.status === 200, `status=${moved.status}`)
  const posMoved = moved.body.deal?.position
  check(
    'server computed a position strictly between neighbours',
    typeof posMoved === 'number' && posMoved > above0.position && posMoved < below0.position,
    `above=${above0.position} moved=${posMoved} below=${below0.position}`,
  )
  check('move bumps the version', moved.body.deal?.version === mover.version + 1, `version=${moved.body.deal?.version}`)

  // ---- stale write ----------------------------------------------------------
  const stale = await call(`/deals/${mover.id}`, {
    method: 'PATCH',
    json: { stage: 'lost', afterId: below0.id, beforeId: null, version: mover.version },
  })
  check('stale version is rejected with 409', stale.status === 409 && stale.body?.error === 'stale_write', `status=${stale.status}`)
  check('409 returns the current deal so the client can merge', stale.body?.deal?.version === moved.body.deal.version)
  const afterStale = await getDeal(mover.id)
  check('rejected write did not change the row', afterStale.position === posMoved)

  // ---- missing / wrong neighbour -------------------------------------------
  const ghost = await call(`/deals/${mover.id}`, {
    method: 'PATCH',
    json: { stage: 'lost', afterId: 'does-not-exist', beforeId: null, version: afterStale.version },
  })
  check('unknown neighbour is rejected', ghost.status === 409 && ghost.body?.error === 'invalid_neighbour', `status=${ghost.status} code=${ghost.body?.error}`)

  // ---- parallel moves inside one stage -------------------------------------
  const sameStage = []
  for (let i = 0; i < 8; i++) sameStage.push(await createDeal(`${MARK} P${i}`, 'lost'))
  created.push(...sameStage)
  const anchor = (await stageColumn('lost')).at(-1)

  const parallel = await Promise.all(
    sameStage.map(async (deal) => move(await getDeal(deal.id), 'lost', anchor.id, null)),
  )
  check(
    '8 simultaneous appends into the same slot all succeed',
    parallel.every((r) => r.status === 200),
    `statuses=${parallel.map((r) => r.status).join(',')}`,
  )
  const afterParallel = await stageColumn('lost')
  const positions = afterParallel.map((d) => d.position)
  check('no two cards share a position', new Set(positions).size === positions.length, `${positions.length} cards`)
  check(
    'column is returned in non-decreasing position order',
    afterParallel.every((_, i) => i === 0 || afterParallel[i - 1].position <= afterParallel[i].position),
  )
  check('no card was lost or duplicated by the parallel writes', sameStage.every((d) => afterParallel.some((x) => x.id === d.id)))
  // Compare column order, not absolute numbers: a rebalance may have renumbered the stage.
  const anchorIndex = afterParallel.findIndex((d) => d.id === anchor.id)
  check(
    'every appended card sits below the anchor',
    anchorIndex >= 0 && sameStage.every((d) => afterParallel.findIndex((x) => x.id === d.id) > anchorIndex),
    `anchor=${anchorIndex}`,
  )

  // ---- parallel cross-stage moves -----------------------------------------
  const wonColumn = await stageColumn('won')
  const wonTop = wonColumn[0]
  const crossStage = []
  for (let i = 0; i < 6; i++) crossStage.push(await createDeal(`${MARK} X${i}`, 'lost'))
  created.push(...crossStage)
  const crossed = await Promise.all(
    crossStage.map(async (deal) => move(await getDeal(deal.id), 'won', null, wonTop?.id ?? null)),
  )
  check(
    '6 simultaneous cross-stage moves all succeed',
    crossed.every((r) => r.status === 200),
    `statuses=${crossed.map((r) => r.status).join(',')}`,
  )
  const wonAfter = await stageColumn('won')
  check('moved cards all landed in the target stage', crossStage.every((d) => wonAfter.some((w) => w.id === d.id)))
  check('target stage stayed unique', new Set(wonAfter.map((d) => d.position)).size === wonAfter.length)
  check('moved cards all landed above the card they were dropped on', crossStage.every((d) => wonAfter.find((w) => w.id === d.id).position < wonTop.position))

  // ---- gap exhaustion and rebalance ---------------------------------------
  // Repeatedly halve the gap between two neighbours: each new card is inserted
  // between the previous card and the same lower neighbour, so the interval
  // shrinks until the server has to renumber the stage.
  const left = await createDeal(`${MARK} L`, 'lost')
  const right = await createDeal(`${MARK} R`, 'lost')
  created.push(left, right)
  const [l0, r0] = ordered(await getDeal(left.id), await getDeal(right.id))

  let tightenOk = true
  let rebalanced = false
  let above = l0
  const inserted = []
  for (let i = 0; i < 22; i++) {
    const card = await createDeal(`${MARK} N${i}`, 'lost')
    created.push(card)
    const res = await move(card, 'lost', above.id, r0.id)
    if (res.status !== 200) {
      tightenOk = false
      console.log(`  insert ${i} failed: ${res.status} ${JSON.stringify(res.body)}`)
      break
    }
    const placed = res.body.deal
    inserted.push(placed)
    above = placed
    if (Number.isInteger(placed.position) && placed.position % 1024 === 0) rebalanced = true
  }
  check('22 progressively tighter inserts all succeed', tightenOk && inserted.length === 22)
  check('a rebalance kicked in before the gap collapsed', rebalanced, `positions=${inserted.slice(-4).map((d) => d.position).join(',')}`)
  const tightColumn = await stageColumn('lost')
  const lIdx = tightColumn.findIndex((d) => d.id === l0.id)
  const rIdx = tightColumn.findIndex((d) => d.id === r0.id)
  const nested = inserted.map((d) => tightColumn.findIndex((x) => x.id === d.id))
  check(
    'nested cards stay ordered between L and R after rebalancing',
    lIdx >= 0 && rIdx > lIdx && nested.every((i) => i > lIdx && i < rIdx) && nested.every((v, i) => i === 0 || v > nested[i - 1]),
    `L=${lIdx} R=${rIdx} nested=${nested.join(',')}`,
  )
  check('positions remain unique after rebalancing', new Set(tightColumn.map((d) => d.position)).size === tightColumn.length)

  // ---- move to the end -----------------------------------------------------
  const lastCard = (await stageColumn('lost')).at(-1)
  const downRes = await move(await getDeal(left.id), 'lost', lastCard.id, null)
  check('moving a card below the last one succeeds', downRes.status === 200, `status=${downRes.status}`)
  const bottomColumn = await stageColumn('lost')
  check('card is now last in the column', bottomColumn.at(-1).id === left.id, `last=${bottomColumn.at(-1).title}`)

  // ---- cleanup -------------------------------------------------------------
  for (const deal of created) await call(`/deals/${deal.id}`, { method: 'DELETE' })
  const leftover = (await call('/deals?view=list&pageSize=100')).body.items.filter((d) => d.title.startsWith(MARK))
  check('fixture cleaned up', leftover.length === 0, `${leftover.length} left behind`)
}

main()
  .catch((error) => {
    check('script completed', false, error.message)
  })
  .finally(() => {
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
