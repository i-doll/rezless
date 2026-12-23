import { appendFileSync, readFileSync } from 'node:fs'

const API = process.env.GITHUB_API_URL || 'https://api.github.com'

export function repo() {
  const r = process.env.GITHUB_REPOSITORY
  if (!r || !/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error('GITHUB_REPOSITORY is not set')
  return r
}

export async function api(path, { method = 'GET', body, allow404 = false } = {}) {
  const token = process.env.GITHUB_TOKEN
  if (!token) throw new Error('GITHUB_TOKEN is not set')
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (allow404 && res.status === 404) return null
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`)
  return res.status === 204 ? null : res.json()
}

/** A GraphQL query; any error in the answer fails it. */
export async function graphql(query, variables) {
  const token = process.env.GITHUB_TOKEN
  if (!token) throw new Error('GITHUB_TOKEN is not set')
  const res = await fetch(process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`GraphQL: HTTP ${res.status}`)
  const answer = await res.json()
  if (answer.errors?.length || !answer.data) throw new Error('GraphQL: the query failed')
  return answer.data
}

export async function paginate(path, max = 2000) {
  const all = []
  for (let page = 1; all.length < max; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const items = await api(`${path}${sep}per_page=100&page=${page}`)
    all.push(...items)
    if (items.length < 100) break
  }
  return all
}

export function event() {
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
}

export function setOutput(name, value) {
  const v = String(value)
  if (/[\r\n]/.test(v)) throw new Error(`output ${name} must be one line`)
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${v}\n`)
}

export function summary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
}
