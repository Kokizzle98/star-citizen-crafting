#!/usr/bin/env node
// The Production check of the release pull request develop -> main
// (docs/workflows/PRODUCTION_CHECK.md). It reads Git and writes one report.
// A green result says that exactly this merge candidate was checked. It is not
// an approval, changes no flag and starts nothing.
//
// PRECHECKED  on GitHub, by .github/workflows/vector-production-check.yml, which has
//             checked out the merge commit. Needs the tree that was reviewed, from the
//             repository variable VECTOR_REVIEWED_TREE, never from the candidate.
// CHECKED     by hand directly before the merge, in a complete clone. Every value comes
//             from the review record and the page of the run, none from the report:
//   node scripts/release/production-check.mjs --base <main sha> --head <develop sha> --tree <reviewed tree>
//     --repository <owner/name> --pull <number> --run <id> --attempt <n> --evidence production-check.json
// STOPPED     everything else, also when a value is missing.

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

/**
 * Whether a filter can match `name`. No copy of GitHub's patterns: a plain name has to be equal, and any other
 * pattern is ruled out only by the plain text in front of its first special character. What is left can match.
 */
export function canMatch(pattern, name) {
  const special = pattern.search(/[^\w./-]/)
  if (special < 0) return !pattern || pattern === name
  // `?` and `+` also concern the character before them.
  return name.startsWith(pattern.slice(0, '?+'.includes(pattern[special]) ? Math.max(0, special - 1) : special))
}

/**
 * The triggers of one workflow and whether a push to main with these files starts it.
 * Reads only the plain forms this repository uses; everything else counts as "starts".
 * `changed` is null when path filters cannot be relied on.
 */
export function readTriggers(source, changed) {
  const unreadable = { triggers: ['unreadable'], starts: true }
  const text = source.replaceAll('\r\n', '\n')
  // Further line breaks of YAML, which the lines below would not see.
  if (/[\r\x85\u2028\u2029\ufeff]/.test(text)) return unreadable
  const lines = text.split('\n').filter(line => line.trim() && !line.trimStart().startsWith('#'))
  const top = lines.filter(line => /^\S/.test(line))
  const start = lines.findIndex(line => /^on:/.test(line))
  if (!top.every(line => /^[\w-]+:/.test(line)) || top.filter(line => /^on:/.test(line)).length !== 1 || lines[start].replace(/#.*/, '').trim() !== 'on:') return unreadable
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
      if (!key || key[2] || triggers.includes(key[1])) return unreadable
      trigger = key[1]
      triggers.push(trigger)
    } else if (trigger === 'pull_request' && /\bclosed\b|\\|(?:^ *-|[:[,]) *[&*]/.test(line)) {
      triggers.push('pull_request closed')
    } else if (trigger === 'push') {
      const item = line.match(/^ *- +(['"]?)([^'"]+)\1\s*$/)
      if (key) {
        if (filters[key[1]]) return { triggers, starts: true }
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
  const { branches, paths, ...other } = filters
  const ruledOut = (list, names) => list?.length > 0 && !list.some(pattern => names.some(name => canMatch(pattern, name)))
  return { triggers, starts: Object.keys(other).length > 0 || !(ruledOut(branches, ['main']) || (changed && ruledOut(paths, changed))) }
}

/** `run` reads Git in the working directory and throws when Git fails. */
export const gitIn = cwd => (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }).trim()

/**
 * `reviewed`: the tree that was reviewed, given from outside. Without it there is no green result.
 * On GitHub: `merge`, `event` (the pull request), `jobs` (results of the other jobs) and `run`.
 * By hand: `base`, `run` (repository, pull, id, attempt as its page shows them) and `evidence`, the report of that run.
 */
export function check({ git, base, head, merge, reviewed, event, jobs, run, evidence, remote = 'origin' }) {
  const problems = []
  const need = (ok, text) => { if (!ok) problems.push(text) }
  const attempt = (...args) => { try { return git(...args) } catch { return null } }
  const report = { schema: 2, kind: 'VECTOR_PRODUCTION_CHECK', stage: event ? 'PRECHECK' : 'FINAL', approval: false }
  report.run = Object.fromEntries(['repository', 'pull', 'id', 'attempt'].map(key => [key, String(run?.[key] ?? '')]))
  need(/^[\w.-]+\/[\w.-]+$/.test(report.run.repository) && ['pull', 'id', 'attempt'].every(key => /^[1-9]\d*$/.test(report.run[key])), 'repository, pull request, run and attempt are not all named')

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
  // Both branches in one answer, now and again at the end.
  const tips = when => {
    const refs = new Map(attempt('ls-remote', remote, 'refs/heads/main', 'refs/heads/develop')?.split('\n').map(line => line.split('\t').reverse()))
    for (const [branch, sha] of [['main', base], ['develop', head]]) {
      const tip = refs.get(`refs/heads/${branch}`)
      need(tip === sha, `${when}: ${branch} is at ${tip || 'an unknown commit'}, this candidate has ${sha}: outdated, a new run is needed`)
    }
  }
  tips('start')
  need(attempt('rev-parse', '--is-shallow-repository') === 'false', 'the clone is not complete')

  // Which files. The merge must give exactly the tree of develop, so nothing is released that develop never had.
  const tree = attempt('merge-tree', '--write-tree', base, head)
  need(SHA.test(tree ?? ''), 'base and head cannot be merged without a conflict')
  if (merge) need(attempt('rev-parse', `${merge}^{tree}`) === tree, 'the tree of the merge candidate differs from the computed merge')
  need(attempt('rev-parse', `${head}^{tree}`) === tree, 'the merge tree differs from the tree of develop: main has changes that develop does not have')
  if (!SHA.test(tree ?? '')) return { ...report, result: 'STOPPED', problems, open: [] }
  const file = name => attempt('show', `${tree}:${name}`)
  const json = name => { try { return JSON.parse(file(name)) } catch { return null } }
  need(SHA.test(reviewed ?? ''), 'no reviewed tree was given from outside')
  if (SHA.test(reviewed ?? '')) need(reviewed === tree, `the merge tree is ${tree}, reviewed was ${reviewed}: this content needs a new review`)
  const changed = git('diff', '--no-renames', '--name-only', '-z', base, tree).split('\0').filter(Boolean)
  const release = json('build/release/RELEASE.json')
  Object.assign(report, {
    mergeTree: tree, reviewedTree: reviewed ?? null, workflowsTree: attempt('rev-parse', `${tree}:.github/workflows`), databaseTree: attempt('rev-parse', `${tree}:database`), version: release?.version ?? null,
    releaseCandidateScmdb: release?.scmdb?.version ?? null, changedFiles: changed.length,
  })
  need(changed.length > 0, 'main already has this state')

  // The release metadata itself is checked by the release preflight; here only what may not change for Production.
  need(release?.releasePhase === 'RC', 'RELEASE.json is not in phase RC')
  need(release?.promotion?.productionAllowed === false, 'productionAllowed must stay false')
  need(release?.version && release.version === file('VERSION') && release.version === json('package.json')?.version, 'VERSION, package.json and RELEASE.json name different versions')

  // What the merge starts by itself.
  report.startsAfterMerge = []
  const actions = new Set()
  // After more than 1,000 commits GitHub starts a workflow whatever its path filter says.
  const reliable = Number(attempt('rev-list', '--count', `${base}..${head}`) ?? Infinity) < 1000
  for (const name of git('ls-tree', '--name-only', '-z', tree, '.github/workflows/').split('\0').filter(f => /\.ya?ml$/i.test(f))) {
    const source = file(name) ?? ''
    const { triggers, starts } = readTriggers(source, reliable ? changed : null)
    const short = path.posix.basename(name)
    need(triggers.every(t => TRIGGERS.includes(t)), `${short} has a trigger that is not allowed: ${triggers.filter(t => !TRIGGERS.includes(t)).join(', ')}`)
    if (!starts) continue
    report.startsAfterMerge.push(short)
    for (const [, action] of source.matchAll(/^[ -]*uses:\s*(\S+)/gm)) actions.add(action)
    need(AFTER_MERGE.includes(short), `the merge would start ${short}`)
  }

  // Results of this very run only. Older green checks of develop prove nothing here.
  if (event) {
    report.jobs = Object.fromEntries(JOBS.map(job => [job, jobs?.[job]?.result ?? 'missing']))
    for (const [job, result] of Object.entries(report.jobs)) need(result === 'success', `job ${job}: ${result}`)
  } else {
    const same = evidence?.kind === report.kind && evidence.schema === report.schema && evidence.stage === 'PRECHECK' && evidence.result === 'PRECHECKED'
      && evidence.problems?.length === 0 && JOBS.every(job => evidence.jobs?.[job] === 'success')
      && ['base', 'head', 'mergeTree', 'reviewedTree', 'workflowsTree', 'databaseTree', 'version'].every(key => evidence[key] === report[key])
      && Object.keys(report.run).every(key => evidence.run?.[key] === report.run[key])
    need(same, 'the evidence does not belong to this candidate and this run, is not green or has no job results')
    if (same) report.jobs = evidence.jobs
  }

  const migrations = git('diff', '--no-renames', '--name-only', '--diff-filter=A', base, tree, '--', 'database/migrations').split('\n').filter(f => /\.sql$/.test(f) && !/[._](rollback|check)\.sql$/i.test(f))
  report.open = [
    'Approval: decision of the owner on exactly this head. This report is none.',
    'LIVE catalog: the private comparison (scripts/release/catalog-check.mjs) is not part of this run. The SCMDB version above is only the mirror this source state was checked with.',
    ...(migrations.length ? [`Database: ${migrations.length} migration file(s) that main does not have. The merge applies none; compare them with the history of the target before the web goes there.`] : []),
    'Hosting: a merge to main can start a Production deployment by itself. Confirm the intended behaviour before the merge.',
    'GitHub: this check holds a merge only if it is a required check of main. It does not lock the branches; after it they can move.',
    `Actions of other repositories in the started workflows, named by a tag that their owners can move: ${[...actions].sort().join(', ') || 'none'}.`,
    event ? 'Final comparison: by hand directly before the merge, see PRODUCTION_CHECK.md. This is only the precheck.'
      : 'Origin of the evidence: a file proves none. Download it from the named run and compare the digest shown there.',
  ]

  // Last of all: has anything moved meanwhile?
  tips('end')
  need(attempt('merge-tree', '--write-tree', base, head) === tree && (!merge || attempt('rev-parse', `${merge}^{tree}`) === tree), 'end: the merge tree is another one')
  return { ...report, result: problems.length ? 'STOPPED' : event ? 'PRECHECKED' : 'CHECKED', problems }
}

export function markdown(report) {
  const row = (name, value) => `| ${name} | ${value ? `\`${value}\`` : 'unknown'} |`
  const list = (title, entries) => entries?.length ? ['', `## ${title}`, '', ...entries.map(entry => `- ${entry}`)] : []
  return [
    '# VECTOR Production check', '',
    `**${report.result}** ${{ PRECHECKED: 'The precheck of this candidate passed. The final comparison is still missing. It is not approved by that, and nothing was published.', CHECKED: 'This candidate was checked. It is not approved by that, and nothing was published.' }[report.result] ?? 'Do not merge this state.'}`, '',
    '| | |', '| --- | --- |',
    row('Base (main)', report.base), row('Head (develop)', report.head), row('Merge tree', report.mergeTree), row('Reviewed tree', report.reviewedTree), row('Workflows tree', report.workflowsTree), row('Database tree', report.databaseTree),
    row('Repository', report.run?.repository), row('Pull request', report.run?.pull), row('Run', report.run?.id), row('Attempt', report.run?.attempt),
    row('Version', report.version), row('SCMDB reference of the candidate', report.releaseCandidateScmdb),
    ...Object.entries(report.jobs ?? {}).map(([job, result]) => row(`Job ${job}`, result)),
    ...list('Problems', report.problems), ...list('Starts by itself after a merge', report.startsAfterMerge), ...list('Open, to be settled outside this check', report.open), '',
  ].join('\n')
}

function main() {
  const { values } = parseArgs({ options: Object.fromEntries(['base', 'head', 'tree', 'repository', 'pull', 'run', 'attempt', 'evidence', 'out'].map(name => [name, { type: 'string' }])) })
  const env = process.env
  const git = gitIn(process.cwd())
  let report
  if (env.GITHUB_ACTIONS === 'true') {
    const pull = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request
    report = check({
      git, merge: git('rev-parse', 'HEAD'), head: pull?.head?.sha, jobs: JSON.parse(env.JOBS || '{}'), reviewed: env.REVIEWED_TREE,
      run: { repository: env.GITHUB_REPOSITORY, pull: pull?.number, id: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT },
      event: { name: env.GITHUB_EVENT_NAME, repository: env.GITHUB_REPOSITORY, baseRef: pull?.base?.ref, headRef: pull?.head?.ref, headRepository: pull?.head?.repo?.full_name },
    })
  } else {
    const evidence = values.evidence && JSON.parse(readFileSync(values.evidence, 'utf8'))
    const run = { repository: values.repository, pull: values.pull, id: values.run, attempt: values.attempt }
    report = check({ git, base: values.base, head: values.head, reviewed: values.tree, run, evidence })
  }
  const text = markdown(report)
  console.log(text)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text)
  if (values.out) {
    mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true })
    writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`)
  }
  if (report.result === 'STOPPED') process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
