// Checks the generated GitHub Pages redirect before it is uploaded: both pages
// lead to the public address in all four places and name no other address.
// Usage: node scripts/check-pages-redirect.mjs <directory>

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const TARGET = 'https://vectorverse.app/'
export const PAGES = ['index.html', '404.html']
const PLACES = {
  refresh: /http-equiv="refresh"\s+content="0; url=([^"]*)"/g,
  canonical: /rel="canonical"\s+href="([^"]*)"/g,
  link: /<a\s+href="([^"]*)"/g,
  script: /window\.location\.replace\(\s*"([^"]*)"\s*\)/g,
}

/** What is wrong with one page; empty when it is right. */
export function problemsOf(html) {
  const problems = []
  for (const [place, pattern] of Object.entries(PLACES)) {
    const found = [...html.matchAll(pattern)].map(match => match[1])
    if (found.length !== 1 || found[0] !== TARGET) problems.push(`${place}: expected ${TARGET}, found ${found.join(', ') || 'nothing'}`)
  }
  for (const [address] of html.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi)) {
    if (address !== TARGET) problems.push(`unexpected address: ${address}`)
  }
  return problems
}

export async function checkDirectory(directory) {
  const problems = []
  for (const page of PAGES) {
    const html = await readFile(path.join(directory, page), 'utf8').catch(() => null)
    problems.push(...(html === null ? ['missing'] : problemsOf(html)).map(problem => `${page}: ${problem}`))
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = process.argv[2] ? await checkDirectory(process.argv[2]) : ['usage: check-pages-redirect.mjs <directory>']
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`Both pages lead to ${TARGET}`)
}
