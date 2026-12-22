import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// Blueprint PR 4: static contract checks of the page, the client view, the
// sidebar link, the dashboard entry and the styles (same approach as the
// Inventory UI tests; there is no component renderer in this repository).

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [page, view, sidebar, dashboard, css, messages, bar, assign, actions, choice] = await Promise.all([
  read('app/vector/blueprints/page.tsx'),
  read('components/blueprints/BlueprintCatalogView.tsx'),
  Promise.all([read('components/layout/VectorSidebar.tsx'), read('components/layout/navigation.ts')]).then(parts => parts.join('\n')),
  read('app/vector/page.tsx'),
  read('app/globals.css'),
  read('lib/blueprints/blueprint-messages.ts'),
  read('components/blueprints/BlueprintPlayerBar.tsx'),
  read('components/blueprints/UnassignedBlueprints.tsx'),
  read('app/vector/blueprints/actions.ts'),
  read('components/blueprints/PlayerChoice.tsx'),
])
const code = source => source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

test('page requires a session, reads through the boundary and covers every catalog state', () => {
  assert.match(page, /await requireUser\(\)/)
  assert.match(page, /getBlueprintPageData\(searchParams\?\.player\)/)
  assert.match(page, /own=\{own\.status === 'success' && own\.target !== null/)
  assert.match(page, /BLUEPRINT_OWN_READ_ERROR/)
  assert.match(page, /currentUserId=\{user\.id\}/)
  assert.match(page, /catalog\.status === 'no_active_dataset'/)
  assert.match(page, /catalog\.status === 'read_error' && <p role="alert">/)
  assert.doesNotMatch(code(page), /supabase\/admin|service_role|createSupabaseServerClient/)
})

test('status is shown as text, and "Nicht vorhanden" only for a complete crew view', () => {
  assert.match(view, /<\/span> Eigener<\/span>/)
  assert.match(view, /<\/span> Verfügbar<\/span>/)
  assert.match(view, /\{complete \? 'Nicht vorhanden' : 'Unbekannt'\}/)
  assert.match(view, /const crewKnown = ownershipAvailable && crew\.status === 'success'/)
  assert.match(view, /const crewComplete = crewKnown && crew\.complete/)
  assert.match(view, /\{crewComplete \|\| \(crewKnown && counts\.UNKNOWN === 0\) \? counts\.UNKNOWN : BLUEPRINT_COUNT_UNAVAILABLE\}/)
  assert.match(view, /crewKnown && !crewComplete && counts\.UNKNOWN > 0 &&/)
  assert.match(messages, /Unbekannt: \$\{count\}\. Kein bekannter Treffer/)
  assert.match(view, /auch: \{nicknames\.join\(', '\)\}/)
  assert.match(view, /deriveBlueprintStatus\(states\.get\(blueprintId\) === 'OWNED', crewOwners\[blueprintId\]\)/)
  for (const source of [view, messages, page]) {
    assert.doesNotMatch(source, /nicht im Besitz|nicht besessen|not owned'/i)
  }
  assert.doesNotMatch(code(view), /scmdb_is_default|isDefault/)
})

test('an unreadable own ownership disables the toggles instead of showing "Unbekannt"', () => {
  assert.match(view, /const ownershipAvailable = own !== null/)
  assert.match(view, /if \(!available\) \{\s*return <span className="blueprint-status blueprint-status--unavailable">Status nicht verfügbar<\/span>/)
  assert.match(view, /disabled=\{!changeable\(row\.blueprint_id\)\}/)
})

test('crew status is optional and its unavailability is explained without blocking personal ownership', () => {
  assert.match(view, /<p className="blueprint-notice">\{BLUEPRINT_CREW_NOTICES\[crew\.status\]\}<\/p>/)
  assert.match(view, /crewKnown && <option value="CREW">Verfügbare<\/option>/)
  assert.match(messages, /no_active_crew: 'Keine aktive Crew ausgewählt\./)
  assert.match(messages, /dein eigener Besitz funktioniert weiter/)
})

test('ownership toggle: confirmed update only, per-row pending, double action guard, accessible name', () => {
  assert.match(view, /if \(!own \|\| pendingRef\.current\.has\(id\) \|\| !changeable\(id\)\) return/)
  assert.match(view, /const result = await submitBlueprintOwnership\(data\)\s*if \(result\.ok\) \{/)
  const confirmed = view.indexOf('if (result.ok) {')
  assert.ok(view.indexOf('setStates((current)') > confirmed, 'ownership state changes only after a confirmed result')
  assert.doesNotMatch(code(view), /router\.refresh|useRouter|revalidatePath/)
  assert.match(view, /data\.set\('blueprintId', id\)/)
  assert.match(view, /state === 'OWNED' \? 'UNMARK' : state === 'REMOVED_BY_USER' \? 'READD' : 'MARK'/)
  assert.match(view, /data\.set\('target', target\)/)
  assert.match(view, /queueRef\.current\.then\(/, 'changes are sent one after another')
  assert.doesNotMatch(code(view), /user_id|userId'/)
  assert.match(view, /aria-pressed=\{ownershipAvailable \? ownedBySelf : undefined\}/)
  assert.match(view, /aria-label=\{`\$\{removed \? 'Wieder aufnehmen' : 'Besitze ich'\}: \$\{row\.displayName\}`\}/)
  assert.match(view, /aria-busy=\{pending \|\| undefined\}/)
  assert.match(view, /aria-disabled=\{pending \|\| undefined\}/)
  assert.match(view, /'Speichert…'/)
})

test('entries without a player stay reachable and are assigned only after preview and confirmation', () => {
  assert.match(bar, /<PlayerChoice path="\/vector\/blueprints" [^>]*unassigned=\{own\.unassigned\}/)
  assert.match(choice, /if \(unassigned > 0\) choices\.push\(\{ id: UNASSIGNED,/)
  assert.match(bar, /own\.players\.length === 1 && own\.unassigned > 0/, 'one player needs the choice too')
  assert.match(page, /revision=\{own\.revision\}/)
  // Only the preview can send; it names what moves, what stays and who will see it.
  assert.equal(assign.match(/action=\{assignBlueprints\}/g).length, 1)
  assert.ok(assign.indexOf('if (preview && player)') < assign.indexOf('action={assignBlueprints}'))
  assert.match(assign, /onSubmit=\{\(event\) => \{ event\.preventDefault\(\); setPreview\(true\) \}\}/)
  for (const text of ['Zuordnung bestätigen', 'Abbrechen', 'schon einen Eintrag', 'sehen die Player dort diese Blueprints']) {
    assert.ok(assign.includes(text), text)
  }
  assert.match(assign, /useState\(''\)/, 'no player is preselected')
  assert.match(actions, /rpc\('move_blueprint_state_v1'/)
  assert.doesNotMatch(code(actions), /user_id/)
})

test('success and error feedback use live regions; focus never falls back to the page body', () => {
  assert.match(view, /<div role="status" className="blueprint-announcement">/)
  assert.match(view, /announcement\?\.kind === 'error' && <div role="alert"/)
  assert.match(view, /BLUEPRINT_OWNERSHIP_SUCCESS_MESSAGES\[result\.code\]/)
  assert.match(view, /BLUEPRINT_OWNERSHIP_ERROR_MESSAGES\[result\.code\]/)
  assert.match(view, /document\.activeElement === document\.body\) resultRef\.current\?\.focus\(\)/)
  assert.match(view, /<p ref=\{resultRef\} tabIndex=\{-1\} className="inventory-filter-result" role="status">/)
})

test('100-plus-100 display, filters reset the display and every control has a label', () => {
  assert.match(view, /useState\(BLUEPRINT_DISPLAY_STEP\)/)
  assert.match(view, /const shownRows = visibleRows\.slice\(0, limit\)/)
  assert.match(view, /setLimit\(\(current\) => current \+ BLUEPRINT_DISPLAY_STEP\)/)
  assert.match(view, /Weitere \{moreStep\} anzeigen/)
  assert.match(view, /function updateFilters[\s\S]*?setLimit\(BLUEPRINT_DISPLAY_STEP\)/)
  for (const control of ['blueprint-search', 'blueprint-gear-filter', 'blueprint-type-filter', 'blueprint-manufacturer-filter',
    'blueprint-ownership-filter', 'blueprint-review-filter', 'blueprint-sort']) {
    assert.match(view, new RegExp(`<label htmlFor="${control}">`))
    assert.match(view, new RegExp(`id="${control}"`))
  }
  assert.match(view, /<option value="REVIEW_REQUIRED">Prüfung nötig<\/option>/)
})

test('REVIEW_REQUIRED is visible as text with the source issues and does not block ownership', () => {
  assert.match(view, /row\.review_state === 'REVIEW_REQUIRED' && <ReviewNote row=\{row\} \/>/)
  assert.match(view, /<span aria-hidden="true">⚠<\/span> Prüfung nötig/)
  assert.match(view, /blueprintSuggestedNameMessage\(row\.scmdb_suggested_name\)/)
  assert.match(view, /Name fehlt in SCMDB/)
  assert.match(messages, /Besitz kann trotzdem markiert werden/)
})

test('table is a labelled, keyboard-scrollable region with column headers', () => {
  assert.match(view, /className="vector-inventory-table blueprint-table" role="region" aria-label="Blueprints" tabIndex=\{0\}/)
  assert.equal((view.match(/<th scope="col">/g) ?? []).length, 5)
})

test('sidebar links to the route and the dashboard offers an entry', () => {
  // UX-2: routes live in components/layout/navigation.ts, rendered by the sidebar.
  assert.match(sidebar, /label: 'Blueprints'[^}]*href: '\/vector\/blueprints', soon: false/)
  assert.match(sidebar, /aria-current=\{active \? 'page' : undefined\}/)
  assert.match(sidebar, /label: 'Inventar'[^}]*href: '\/vector\/inventory'/)
  assert.match(dashboard, /<Link\s+href="\/vector\/blueprints"\s+className="vector-module-card vector-module-card--link"/)
  assert.match(dashboard, /VERFÜGBAR[\s\S]*?<h2>Blueprints<\/h2>/)
})

test('status styles exist and never rely on colour alone', () => {
  for (const selector of ['.blueprint-status--self', '.blueprint-status--crew', '.blueprint-status--unknown',
    '.blueprint-review__chip', ".blueprint-toggle[aria-pressed='true']", '.blueprint-filter-controls']) {
    assert.ok(css.includes(selector), selector)
  }
  assert.match(css, /@media \(max-width: 700px\) \{\s*\.blueprint-filter-controls/)
})
