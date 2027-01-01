import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runDomainPrecheck } from '../scripts/domain-precheck/precheck.mjs'
import { DOMAIN_REGISTER } from '../scripts/domain-precheck/register.mjs'
import { buildObservation } from '../scripts/domain-precheck/observation.mjs'
import { OUTCOME, buildPrBody, buildSummary, decide } from '../scripts/scmdb-sync/decide.mjs'
import { retainPtu } from '../scripts/scmdb-sync/retain-ptu.mjs'
import { SHA, VERSIONS, clone, makeMirror, rebuild } from './domain-precheck-fixture.mjs'

// The mirror run with the PTU switch of SCMDB (DATASET_PIPELINE_V1.md 35.4 and 36.2), in the order of the
// workflow: upstream files, retain-ptu, precheck, decision. Reproduces the runs held since 2026-12-25: SCMDB
// changed only `ptu_enabled` from true to false and all ten domains were held. Synthetic data, no network.

const LIVE_NEW = '4.10.2-live.3000'
const PTU_NEW = '4.10.3-ptu.4000'
const roleFiles = docs => {
  const names = Object.fromEntries(Object.entries(DOMAIN_REGISTER.static_roles).map(([role, spec]) => [role, spec.file]))
  for (const [channel, entry] of Object.entries(docs.static.latest.channels)) {
    for (const [role, name] of Object.entries(entry.files)) names[`${channel}/${role}`] = name
  }
  return names
}
/** The mirror as files: name -> text. */
const filesOf = docs => Object.fromEntries(Object.entries(roleFiles(docs)).flatMap(([role, name]) => {
  const [channel, key] = role.includes('/') ? role.split('/') : [null, role]
  const doc = channel ? docs.channels[channel]?.[key] : docs.static[key]
  return doc === undefined ? [] : [[name, JSON.stringify(doc)]]
}))

/** One run. `files` is what the upstream has; returns the decision and the mirror the run would propose. */
async function mirrorRun(t, baseline, upstream) {
  const dir = path.join(await mkdtemp(path.join(tmpdir(), 'scmdb-mirror-')), 'scmdb')
  t.after(() => rm(path.dirname(dir), { recursive: true, force: true }))
  await mkdir(dir)
  for (const [name, content] of Object.entries(upstream)) await writeFile(path.join(dir, name), content)
  const ptu = await retainPtu({ candidateDir: dir, readBaseline: name => (name in baseline ? Buffer.from(baseline[name]) : null) })
  const mirror = {}
  for (const name of await readdir(dir)) mirror[name] = await readFile(path.join(dir, name), 'utf8')
  const side = files => {
    const names = roleFiles({ static: { latest: JSON.parse(files['latest.json']) } })
    return { versions: clone(VERSIONS), files: Object.fromEntries(Object.entries(names).filter(([, name]) => name in files).map(([role, name]) => [role, files[name]])) }
  }
  const precheck = runDomainPrecheck({
    baseline: side(baseline), candidate: { ...side(mirror), sourceExport: { upstreamCommitSha: SHA, retrievedAt: '2026-12-31T03:16:00.000Z' } },
  })
  return { ptu, mirror, precheck, decision: decide(precheck) }
}

const settings = (docs, changes) => { Object.assign(docs.static.site_settings, changes); return docs }
/** Upstream after a new LIVE build with one changed blueprint. */
const newLive = docs => {
  const next = rebuild(clone(docs), 'live', '3000')
  next.channels.live.crafting_blueprints.blueprints[0].tag = 't1-new'
  return next
}
const withoutPtu = docs => { delete docs.static.latest.channels.ptu; delete docs.channels.ptu; return docs }
const ptuNames = files => Object.keys(files).filter(name => /-ptu\.\d/.test(name)).sort()
const resultOf = (run, channel) => run.precheck.channels[channel].result
const held = run => {
  assert.equal(run.decision.outcome, OUTCOME.HELD)
  for (const channel of ['LIVE', 'PTU']) assert.equal(resultOf(run, channel), 'HELD_FOR_REVIEW', channel)
}
const before = makeMirror()
const baseline = filesOf(before)

test('PTU off is the only change: nothing is held, repeated runs give the same result', async t => {
  const first = await mirrorRun(t, baseline, filesOf(settings(clone(before), { ptu_enabled: false })))
  assert.equal(first.decision.outcome, OUTCOME.OBSERVE)
  assert.deepEqual(first.precheck.findings, [{ scope: 'GLOBAL', code: 'SITE_SETTINGS_CHANNEL_SWITCHED', key: 'ptu_enabled', channel: 'PTU', enabled: false }])
  assert.deepEqual(first.precheck.acknowledgements, [], 'nobody acknowledged anything')
  assert.deepEqual(first.ptu, { state: 'STALE', version: before.static.latest.channels.ptu.version, reason: 'DISABLED_UPSTREAM' })
  const again = await mirrorRun(t, baseline, filesOf(settings(clone(before), { ptu_enabled: false })))
  assert.deepEqual(again.decision, first.decision)
  // Once taken over there is no change left to report.
  const settled = await mirrorRun(t, first.mirror, filesOf(settings(clone(before), { ptu_enabled: false })))
  assert.equal(settled.decision.outcome, OUTCOME.OBSERVE)
  assert.deepEqual(settled.precheck.findings, [])
})

for (const [name, change] of [
  ['the PTU files are gone', withoutPtu],
  ['the PTU files are still there', docs => docs],
  ['a new and broken PTU file is there', docs => { const next = rebuild(docs, 'ptu', '4000'); delete next.channels.ptu.merged; next.channels.ptu.crafting_items = 'broken'; return next }],
]) {
  test(`PTU off with a new LIVE: LIVE is proposed, PTU stays as it was (${name})`, async t => {
    const run = await mirrorRun(t, baseline, filesOf(settings(change(newLive(before)), { ptu_enabled: false })))
    assert.equal(run.decision.outcome, OUTCOME.PUBLISH)
    assert.deepEqual(run.decision.changed_channels.map(({ channel, build }) => ({ channel, build })), [{ channel: 'LIVE', build: LIVE_NEW }])
    assert.equal(resultOf(run, 'PTU'), 'UNCHANGED')
    assert.equal(run.ptu.state, 'STALE')
    assert.equal(run.ptu.reason, 'DISABLED_UPSTREAM')
    // The historical PTU files are the same bytes, no newer one joins, and none of them is LIVE.
    assert.deepEqual(ptuNames(run.mirror), ptuNames(baseline))
    for (const file of ptuNames(baseline)) assert.equal(run.mirror[file], baseline[file], file)
    const { channels } = JSON.parse(run.mirror['latest.json'])
    assert.equal(channels.live.version, LIVE_NEW)
    assert.ok(Object.values(channels.live.files).every(file => !file.includes('-ptu.')))
    assert.match(buildSummary(run.decision, run.precheck, { mode: 'dry-run' }), /PTU is off upstream[^\n]*not available/)
    assert.match(buildPrBody(run.decision, run.precheck), /PTU is off upstream/)
    assert.ok(buildObservation(run.precheck, { observedAt: '2026-12-31T03:17:00.000Z' }))
  })
}

test('PTU comes back: compared as usual, a broken PTU holds again', async t => {
  const off = (await mirrorRun(t, baseline, filesOf(settings(withoutPtu(clone(before)), { ptu_enabled: false })))).mirror
  const same = await mirrorRun(t, off, filesOf(clone(before)))
  assert.equal(same.ptu.state, 'CURRENT')
  assert.equal(same.decision.outcome, OUTCOME.OBSERVE)
  assert.equal(same.precheck.findings[0].enabled, true)

  const back = rebuild(clone(before), 'ptu', '4000')
  back.channels.ptu.crafting_blueprints.blueprints[0].tag = 't1-ptu'
  const next = await mirrorRun(t, off, filesOf(back))
  assert.equal(next.decision.outcome, OUTCOME.PUBLISH)
  assert.deepEqual(next.decision.changed_channels.map(({ channel, build }) => ({ channel, build })), [{ channel: 'PTU', build: PTU_NEW }])
  assert.equal(resultOf(next, 'LIVE'), 'UNCHANGED')
  assert.match(buildSummary(next.decision, next.precheck, { mode: 'dry-run' }), /PTU is on again upstream/)

  delete back.channels.ptu.merged
  assert.equal((await mirrorRun(t, off, filesOf(back))).decision.outcome, OUTCOME.HELD)

  // Switched on, but no PTU data yet: the last state stays, LIVE goes on.
  const empty = await mirrorRun(t, off, filesOf(withoutPtu(newLive(before))))
  assert.deepEqual([empty.ptu.state, empty.ptu.reason, empty.decision.outcome], ['STALE', 'MISSING_UPSTREAM', OUTCOME.PUBLISH])
})

test('PTU off never releases an invalid LIVE source', async t => {
  const cases = {
    'LIVE missing': docs => { delete docs.static.latest.channels.live; delete docs.channels.live },
    'LIVE file missing': docs => { delete docs.channels.live.crafting_blueprints },
    'LIVE section missing': docs => { delete docs.channels.live.merged.blueprintPools },
    'LIVE file of another build': docs => { docs.channels.live.crafting_items.version = PTU_NEW },
    'LIVE build unreadable': docs => { docs.static.latest.channels.live.version = '4.10-live' },
  }
  for (const [name, breakIt] of Object.entries(cases)) {
    const docs = settings(newLive(before), { ptu_enabled: false })
    breakIt(docs)
    const run = await mirrorRun(t, baseline, filesOf(docs))
    assert.equal(run.decision.outcome, OUTCOME.HELD, name)
    assert.ok(run.precheck.channels.LIVE === undefined || resultOf(run, 'LIVE') === 'HELD_FOR_REVIEW', name)
    assert.throws(() => buildPrBody(run.decision, run.precheck), /PR_BODY_ONLY_FOR_PUBLISH/)
  }
})

test('every other settings change holds as before, with or without the PTU switch', async t => {
  const cases = {
    'mixed with another known key': { ptu_enabled: false, blueprints_enabled: false },
    'mixed with scenario_overrides': { ptu_enabled: false, scenario_overrides: { live: { A: false }, ptu: { A: false } } },
    'mixed with an unknown key': { ptu_enabled: false, brand_new: 1 },
    'another key alone': { mema_enabled: false },
    'an unknown key alone': { live_enabled: false },
    'null': { ptu_enabled: null },
    'text': { ptu_enabled: 'false' },
    'number': { ptu_enabled: 0 },
    'removed': { ptu_enabled: undefined },
  }
  for (const [name, changes] of Object.entries(cases)) {
    const run = await mirrorRun(t, baseline, filesOf(settings(newLive(before), changes)))
    held(run)
    const finding = run.precheck.findings.find(entry => entry.code === 'SITE_SETTINGS_CHANGED')
    assert.match(finding?.change_hash ?? '', /^[0-9a-f]{64}$/, name)
    assert.ok(!run.precheck.findings.some(entry => entry.code === 'SITE_SETTINGS_CHANNEL_SWITCHED'), name)
  }
})

test('off upstream and never mirrored: PTU is not taken over', async t => {
  const base = filesOf(withoutPtu(clone(before)))
  const run = await mirrorRun(t, base, filesOf(settings(clone(before), { ptu_enabled: false })))
  assert.deepEqual(run.ptu, { state: 'MISSING', version: null, reason: 'DISABLED_UPSTREAM' })
  assert.deepEqual(ptuNames(run.mirror), [])
  assert.equal(JSON.parse(run.mirror['latest.json']).channels.ptu, undefined)
})

test('the decision takes only one well-formed switch of the registered key', async t => {
  const { precheck } = await mirrorRun(t, baseline, filesOf(settings(newLive(before), { ptu_enabled: false })))
  const [good] = precheck.findings
  const outcome = findings => decide({ ...precheck, findings }).outcome
  assert.equal(outcome([good]), OUTCOME.PUBLISH)
  const accepted = { scope: 'GLOBAL', code: 'SITE_SETTINGS_CHANGE_ACCEPTED', keys: ['x'], change_hash: 'a'.repeat(64) }
  for (const findings of [
    [good, good], [good, accepted], [{ ...good, scope: 'LIVE' }], [{ ...good, channel: 'LIVE' }], [{ ...good, key: 'live_enabled' }],
    [{ ...good, key: 'toString' }], [{ ...good, enabled: 'false' }], [good, { scope: 'PTU', code: 'MISSING_FILE' }],
  ]) assert.equal(outcome(findings), OUTCOME.HELD, JSON.stringify(findings))
})
