#!/usr/bin/env node
// The Production check of the release pull request develop -> main
// (docs/workflows/PRODUCTION_CHECK.md). It reads Git and writes one report.
// A green result says that exactly this merge candidate was checked. It is not
// an approval, changes no flag and starts nothing.
//
// On GitHub: called by .github/workflows/vector-production-check.yml, which has
// checked out the merge commit of the pull request.
// Before a merge, on a clone with both branches fetched, with the report of the
// green run (artifact vector-production-check):
//   node scripts/release/production-check.mjs --base <main sha> --head <develop sha> --evidence production-check.json

import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

/** The only workflows that a push to main may start. Neither writes the repository or a database. */
export const AFTER_MERGE = ['vector-calculation-tests.yml', 'vector-pages-redirect.yml']
/** The jobs of the workflow whose results count. */
export const JOBS = ['release-metadata', 'scmdb-mirror', 'code']
const TRIGGERS = ['pull_request', 'push', 'schedule', 'workflow_call', 'workflow_dispatch']
const SHA = /^[0-9a-f]{40}$/

/** The glob of a path filter, as far as the workflows use it. */
const glob = pattern => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  .replaceAll('**', '\0').replaceAll('*', '[^/]*').replaceAll('\0', '.*')}$`)

/**
 * The triggers of one workflow and whether a push to main with these files starts it.
 * Reads only the plain forms this repository uses; everything else counts as "starts".
 */
export function readTriggers(source, changed) {
  const lines = source.replaceAll('\r\n', '\n').split('\n').filter(line => line.trim() && !line.trimStart().startsWith('#'))
  const start = lines.findIndex(line => /^on:/.test(line))
  const unreadable = { triggers: ['unreadable'], starts: true }
  if (start < 0 || lines[start].replace(/#.*/, '').trim() !== 'on:') return unreadable
  const end = lines.findIndex((line, i) => i > start && /^\S/.test(line))
  const block = lines.slice(start + 1, end < 0 ? undefined : end)
  const indent = block[0]?.match(/^ */)[0].length
  const triggers = []
  const filters = {}
  let trigger, filter
  for (const line of block) {
    const depth = line.match(/^ */)[0].length
    const key = line.match(/^ *([\w-]+):\s*(.*)$/)
    if (depth === indent) {
      if (!key || key[2]) return unreadable
      trigger = key[1]
      triggers.push(trigger)
    } else if (trigger === 'pull_request' && /\bclosed\b/.test(line)) {
      triggers.push('pull_request closed')
    } else if (trigger === 'push') {
      const item = line.match(/^ *- +(['"]?)([^'"]+)\1\s*$/)
      if (key) {
        filter = filters[key[1]] = []
        if (key[2]) {
          const list = key[2].match(/^\[(.*)\]\s*$/)
          if (!list) return { triggers, starts: true }
          filter.push(...list[1].split(',').map(entry => entry.trim().replace(/^(['"])(.*)\1$/, '$2')))
        }
      } else if (item && filter) filter.push(item[2])
      else return { triggers, starts: true }
    }
  }
  if (!triggers.includes('push')) return { triggers, starts: false }
  const plain = Object.keys(filters).every(name => name === 'branches' || name === 'paths') && !Object.values(filters).flat().some(f => f.startsWith('!'))
  const starts = !plain || ((!filters.branches || filters.branches.some(branch => glob(branch).test('main')))
    && (!filters.paths || changed.some(file => filters.paths.some(filter => glob(filter).test(file)))))
  return { triggers, starts }
}

/** `run` reads Git in the working directory and throws when Git fails. */
export const gitIn = cwd => (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }).trim()

/**
 * `event`: the pull request (repository, base, head, number), absent for the local run.
 * `jobs`: the results of the other jobs, absent for the local run.
 * `evidence`: the report of an earlier run that has to belong to this candidate.
 */
export function check({ git, base, head, merge, event, jobs, evidence, remote = 'origin' }) {
  const problems = []
  const need = (ok, text) => { if (!ok) problems.push(text) }
  const attempt = (...args) => { try { return git(...args) } catch { return null } }
  const report = { schema: 1, kind: 'VECTOR_PRODUCTION_CHECK', approval: false }

  // Who asks, and for what. A wrong source ends red; a skipped job would count as passed.
  if (event) {
    need(event.name === 'pull_request', `event is ${event.name}, expected pull_request`)
    need(event.baseRef === 'main', `base branch is ${event.baseRef}, expected main`)
    need(event.headRef === 'develop', `source branch is ${event.headRef}, expected develop`)
    need(event.repository && event.headRepository === event.repository, 'the source is another repository')
  }

  // Which commits. The merge commit GitHub has made names them; the event can lag behind.
  if (merge) {
    const parents = attempt('rev-list', '--parents', '-n', '1', merge)?.split(' ').slice(1) ?? []
    need(parents.length === 2, 'the checked out commit is no merge candidate with two parents')
    need(parents[1] === head, `the merge candidate does not contain the head of the pull request (${parents[1]} instead of ${head})`)
    base = parents[0]
  }
  Object.assign(report, { base, head, mergeCommit: merge ?? null })
  if (!SHA.test(base ?? '') || !SHA.test(head ?? '') || attempt('cat-file', '-e', `${base}^{commit}`) === null || attempt('cat-file', '-e', `${head}^{commit}`) === null) {
    return { ...report, result: 'STOPPED', problems: [...problems, 'base and head are not both available as full commit SHA'], open: [] }
  }
  for (const [branch, sha] of [['main', base], ['develop', head]]) {
    const tip = attempt('ls-remote', remote, `refs/heads/${branch}`)?.split(/\s/)[0]
    need(tip === sha, `${branch} is at ${tip || 'an unknown commit'}, this candidate has ${sha}: outdated, a new run is needed`)
  }

  // Which files. The merge must give exactly the tree of develop, so nothing is released that develop never had.
  const tree = attempt('merge-tree', '--write-tree', base, head)
  need(SHA.test(tree ?? ''), 'base and head cannot be merged without a conflict')
  if (merge) need(attempt('rev-parse', `${merge}^{tree}`) === tree, 'the tree of the merge candidate differs from the computed merge')
  need(attempt('rev-parse', `${head}^{tree}`) === tree, 'the merge tree differs from the tree of develop: main has changes that develop does not have')
  if (!SHA.test(tree ?? '')) return { ...report, result: 'STOPPED', problems, open: [] }
  const file = name => attempt('show', `${tree}:${name}`)
  const json = name => { try { return JSON.parse(file(name)) } catch { return null } }
  const changed = git('diff', '--no-renames', '--name-only', base, tree).split('\n').filter(Boolean)
  const release = json('build/release/RELEASE.json')
  Object.assign(report, {
    mergeTree: tree, databaseTree: attempt('rev-parse', `${tree}:database`), version: release?.version ?? null,
    releaseCandidateScmdb: release?.scmdb?.version ?? null, changedFiles: changed.length,
  })
  need(changed.length > 0, 'main already has this state')

  // The release metadata itself is checked by the release preflight; here only what may not change for Production.
  need(release?.releasePhase === 'RC', 'RELEASE.json is not in phase RC')
  need(release?.promotion?.productionAllowed === false, 'productionAllowed must stay false')
  need(release?.version && release.version === file('VERSION') && release.version === json('package.json')?.version, 'VERSION, package.json and RELEASE.json name different versions')

  // What the merge starts by itself.
  report.startsAfterMerge = []
  for (const name of git('ls-tree', '--name-only', tree, '.github/workflows/').split('\n').filter(f => /\.ya?ml$/.test(f))) {
    const { triggers, starts } = readTriggers(file(name) ?? '', changed)
    const short = path.posix.basename(name)
    need(triggers.every(t => TRIGGERS.includes(t)), `${short} has a trigger that is not allowed: ${triggers.filter(t => !TRIGGERS.includes(t)).join(', ')}`)
    if (!starts) continue
    report.startsAfterMerge.push(short)
    need(AFTER_MERGE.includes(short), `the merge would start ${short}`)
  }

  // Results of this very run only. Older green checks of develop prove nothing here.
  if (jobs) {
    report.jobs = Object.fromEntries(JOBS.map(job => [job, jobs[job]?.result ?? 'missing']))
    for (const [job, result] of Object.entries(report.jobs)) need(result === 'success', `job ${job}: ${result}`)
  }
  if (evidence !== undefined) {
    const same = evidence?.kind === report.kind && evidence.result === 'CHECKED' && JOBS.every(job => evidence.jobs?.[job] === 'success')
      && ['base', 'head', 'mergeTree', 'databaseTree', 'version'].every(key => evidence[key] === report[key])
    need(same, 'the evidence does not belong to this candidate, is not green or has no job results')
  }

  const migrations = git('diff', '--no-renames', '--name-only', '--diff-filter=A', base, tree, '--', 'database/migrations').split('\n').filter(f => /\.sql$/.test(f) && !/[._](rollback|check)\.sql$/i.test(f))
  report.open = [
    'Approval: decision of the owner on exactly this head. This report is none.',
    'LIVE catalog: the private comparison (scripts/release/catalog-check.mjs) is not part of this run. The SCMDB version above is only the mirror this source state was checked with.',
    ...(migrations.length ? [`Database: ${migrations.length} migration file(s) that main does not have. The merge applies none; compare them with the history of the target before the web goes there.`] : []),
    'Hosting: a merge to main can start a Production deployment by itself. Confirm the intended behaviour before the merge.',
    'GitHub: this check holds a merge only if it is a required check of main.',
    ...(jobs || evidence !== undefined ? [] : ['Build and tests: not part of this local run.']),
  ]
  return { ...report, result: problems.length ? 'STOPPED' : 'CHECKED', problems }
}

export function markdown(report) {
  const row = (name, value) => `| ${name} | ${value ? `\`${value}\`` : 'unknown'} |`
  const list = (title, entries) => entries?.length ? ['', `## ${title}`, '', ...entries.map(entry => `- ${entry}`)] : []
  return [
    '# VECTOR Production check', '',
    `**${report.result}** ${report.result === 'CHECKED' ? 'This candidate was checked. It is not approved by that, and nothing was published.' : 'Do not merge this state.'}`, '',
    '| | |', '| --- | --- |',
    row('Base (main)', report.base), row('Head (develop)', report.head), row('Merge tree', report.mergeTree), row('Database tree', report.databaseTree),
    row('Version', report.version), row('SCMDB reference of the candidate', report.releaseCandidateScmdb),
    ...Object.entries(report.jobs ?? {}).map(([job, result]) => row(`Job ${job}`, result)),
    ...list('Problems', report.problems), ...list('Starts by itself after a merge', report.startsAfterMerge), ...list('Open, to be settled outside this check', report.open), '',
  ].join('\n')
}

function main() {
  const { values } = parseArgs({ options: { base: { type: 'string' }, head: { type: 'string' }, evidence: { type: 'string' }, out: { type: 'string' } } })
  const env = process.env
  const git = gitIn(process.cwd())
  let report
  if (env.GITHUB_ACTIONS === 'true') {
    const pull = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request
    report = check({
      git, merge: git('rev-parse', 'HEAD'), head: pull?.head?.sha, jobs: JSON.parse(env.JOBS || '{}'),
      event: { name: env.GITHUB_EVENT_NAME, repository: env.GITHUB_REPOSITORY, baseRef: pull?.base?.ref, headRef: pull?.head?.ref, headRepository: pull?.head?.repo?.full_name },
    })
  } else {
    const evidence = values.evidence && JSON.parse(readFileSync(values.evidence, 'utf8'))
    report = check({ git, base: values.base, head: values.head, evidence })
  }
  const text = markdown(report)
  console.log(text)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text)
  if (values.out) {
    mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true })
    writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`)
  }
  if (report.result !== 'CHECKED') process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
