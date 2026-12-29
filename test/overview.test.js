import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'

const plan = (s, name, extra = {}) => s.admin('plan', {name, uses: 5, price: 100, currency: 'USD', cap: 0.5, scope: 'all', mode: 'auto', validity: 'forever', allServices: true, allCountries: true, services: [], countries: [], manual: false, ...extra})

test('overview filters state and paginates inside SQL', async t => {
  let now = Date.parse('2026-01-01T00:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const s = openStore(':memory:', randomBytes(32))
  t.after(() => s.close())
  const forever = plan(s, '永久卡')
  const timed = plan(s, '30天卡', {validity: 'issue', days: 30})
  const first = plan(s, '首取30天', {validity: 'first', days: 30})
  for (let i = 0; i < 5; i++) s.admin('issue', {id: forever.id, count: 10})
  const [tc] = s.admin('issue', {id: timed.id, count: 1}).codes
  const [fc] = s.admin('issue', {id: first.id, count: 1}).codes
  // pagination: 52 cards total, page size 10
  const all = s.admin('overview', {size: 10, page: 1})
  assert.equal(all.cardCount, 52); assert.equal(all.cards.length, 10)
  const p2 = s.admin('overview', {size: 10, page: 2})
  assert.equal(p2.cards.length, 10); assert.notEqual(p2.cards[0].id, all.cards[0].id)
  assert.equal(s.admin('overview', {size: 10, page: 6}).cards.length, 2)
  // state filter
  assert.equal(s.admin('overview', {size: 10, state: 'fresh'}).cardCount, 52)
  assert.equal(s.admin('overview', {size: 10, state: 'expired'}).cardCount, 0)
  // advance 31 days: the issue-validity card expires, first-validity one stays fresh (no firstAt yet)
  now += 31 * 86400000
  const exp = s.admin('overview', {size: 10, state: 'expired'})
  assert.equal(exp.cardCount, 1); assert.equal(exp.cards[0].tail, tc.slice(-6))
  const fresh = s.admin('overview', {size: 100, state: 'fresh'})
  assert.equal(fresh.cardCount, 51); assert.ok(fresh.cards.some(c => c.tail === fc.slice(-6)))
  assert.ok(!fresh.cards.some(c => c.tail === tc.slice(-6)))
  // search + goods filter still combine with state
  assert.equal(s.admin('overview', {size: 10, state: 'fresh', goods: forever.id}).cardCount, 50)
  assert.equal(s.admin('overview', {size: 10, state: 'expired', q: tc.slice(-4)}).cardCount, 1)
})

test('static assets are gzip + ETag cached, HTML and API stay no-store', async t => {
  const s = openStore(':memory:', randomBytes(32))
  t.after(() => s.close())
  const server = createApp(s, randomBytes(16).toString('hex'))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const css = await fetch(base + '/style.css', {headers: {'accept-encoding': 'gzip'}})
  assert.equal(css.status, 200)
  assert.equal(css.headers.get('content-encoding'), 'gzip')
  assert.match(css.headers.get('cache-control'), /public/)
  assert.ok(css.headers.get('etag'))
  const again = await fetch(base + '/style.css', {headers: {'accept-encoding': 'gzip', 'if-none-match': css.headers.get('etag')}})
  assert.equal(again.status, 304); assert.equal((await again.arrayBuffer()).byteLength, 0)
  const html = await fetch(base + '/')
  assert.equal(html.status, 200); assert.equal(html.headers.get('cache-control'), 'no-store')
  const cat = await fetch(base + '/api/catalog')
  assert.equal(cat.status, 200); assert.equal(cat.headers.get('cache-control'), 'no-cache')
  const etag = cat.headers.get('etag'); assert.ok(etag)
  const cat304 = await fetch(base + '/api/catalog', {headers: {'if-none-match': etag}})
  assert.equal(cat304.status, 304)
})
