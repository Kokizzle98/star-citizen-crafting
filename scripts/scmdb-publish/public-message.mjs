// Logs and summaries of the workflow are public, the data is not. A parser or a
// database can quote its input in an error, so only messages of this project's
// own code are shown, all others by their kind.

export function publicMessage(error) {
  if (/^(SCMDB_|FABRICATOR_|USAGE\b)/.test(error?.message ?? '')) return error.message.slice(0, 1000)
  return `${error?.name ?? 'Error'}${/^[A-Z0-9_]+$/.test(error?.code ?? '') ? ` ${error.code}` : ''} (details withheld, this log is public)`
}
