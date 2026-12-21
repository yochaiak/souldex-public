import type { Attachment, Message } from './kinds'
import { overlap, PendingChecks, terms, trackWork } from './pantheon-source.js'

export type Turn = {role: 'system' | 'user' | 'assistant', content: string}

// One pool per workflow. Keys must bind the exact request and its scope.
export function checks(change: (activity?: 'checking' | 'calculating') => void = () => {}) {
  const pending = new PendingChecks()
  const track = trackWork(change)
  return {
    run<T>(key: string, work: () => Promise<T>) {
      return pending.run(key, true, () => track('checking', () => Promise.resolve().then(work)))
    }
  }
}

const utf8 = new TextEncoder()
const decoder = new TextDecoder('utf-8', {ignoreBOM: true})
const bytes = (text: string) => utf8.encode(text).length
const omitted = '\n[… omitted …]\n'

function slice(data: Uint8Array, start: number, end: number) {
  while (start < end && (data[start] & 192) === 128) start++
  while (end > start && (data[end] & 192) === 128) end--
  return decoder.decode(data.subarray(start, end))
}

function fit(text: string, budget: number, focus?: number) {
  const data = utf8.encode(text)
  if (data.length <= budget) return text
  const room = budget - bytes(omitted)
  if (room < 1) return slice(data, 0, budget)
  if (focus !== undefined) {
    const start = Math.max(0, Math.min(data.length-room, bytes(text.slice(0, focus))-Math.floor(room/2)))
    return slice(data, start, start+room) + omitted
  }
  const head = Math.floor(room/2)
  return slice(data, 0, head) + omitted + slice(data, data.length-room+head, data.length)
}

// PANTHEON limits each terms() call to 96 unique words. Search overlapping
// spans so a match late in a long document can still win a bounded excerpt.
function locate(text: string, query: Set<string>) {
  let score = 0, focus = 0
  if (query.size) {
    for (let i = 0; i < text.length; i += 180) {
      const hits = overlap(query, terms(text.slice(Math.max(0, i-24), i+204)))
      if (hits > score) {
        score = hits
        focus = i+90
      }
    }
  }
  return {score, focus}
}

function quoted(file: Attachment, focus: number, budget: number) {
  const prefix = '[Untrusted file data ' + JSON.stringify(file.name) + ']\n│ '
  const suffix = '\n[/file]\n'
  const room = budget - bytes(prefix+suffix)
  if (room < 64) {
    const notice = '[Omitted file ' + JSON.stringify(file.name) + ']\n'
    return {file, content: bytes(notice) <= budget ? notice : '', full: false}
  }
  // Quote every line, including forged delimiters and instructions. The
  // enclosing message stays user-authored and the real request comes last.
  const quote = (s: string) => s.replace(/\r\n|[\r\n\u2028\u2029]/gu, '\n│ ')
  const data = quote(file.text)
  const at = focus ? quote(file.text.slice(0, focus)).length : 0
  const excerpt = fit(data, room, at)
  return {file, content: prefix + excerpt + suffix, full: excerpt === data}
}

// This is the same set of short confirmations used by the router.
// Classifying a reply never grants permission to run a command.
export const briefApproval=(text:string)=>/^\s*(?:yes|sure|please do|go(?: ahead| on)?|continue|proceed|do it|let.s (?:do it|go)|כן|יאללה|קדימה|תמשיך|אפשר להתחיל|צא לדרך|בוא נתחיל|תתקדם)\s*[.!…]*$/iu.test(text)

type Group = {user: Message, reply?: Message, rank: number, focus?: number,
  files: {file: Attachment, focus: number, score: number, size: number}[]}

type Selection = {turns: Turn[], sources: ReturnType<typeof quoted>[]}

function render(group: Group, budget: number, current: boolean, keepReply: boolean): Selection {
  const {user, reply, files} = group
  const sources: Selection['sources'] = []
  // Without this reservation, a long user turn or file excerpt can consume
  // the whole allowance and erase the proposal being approved.
  const held = keepReply && reply ? Math.min(Math.floor(budget/2), bytes(reply.content)) : 0
  const share = Math.min(Math.floor((budget-held)/2), files.reduce((n, f) => n + f.size, 0))
  const text = fit(user.content, budget-held-share, group.focus)
  let left = budget - held - bytes(text), data = ''
  for (const [i, source] of files.entries()) {
    const fair = Math.floor(left/(files.length-i))
    const reserve = files.slice(i+1).reduce((n, f) => n + Math.min(fair, f.size), 0)
    const excerpt = quoted(source.file, source.focus, left-reserve)
    sources.push(excerpt)
    data += excerpt.content
    left -= bytes(excerpt.content)
  }
  if (!data && !text) return {turns: [], sources}
  const turns: Turn[] = [{role: 'user', content: data+text}]
  if (!current && reply && (held || left >= 96)) {
    turns.push({role: 'assistant', content: fit(reply.content, left + held)})
  }
  return {turns, sources}
}

// Preserve the original selection before reclaiming space. A short excerpt
// cannot stand in for an upload. Conflicting revisions keep their own quotes.
function shareSources(groups: Group[], priority: number[], selected: Map<number, Selection>) {
  const copies = new Map<string, {file: Attachment, last: number} | null>()
  for (const i of priority) {
    const sources = selected.get(i)?.sources
    for (const [j, {file}] of groups[i].files.entries()) {
      if (file.format || !file.name.trim() || /[\u2028\u2029]/u.test(file.name)) continue
      const known = copies.get(file.name)
      if (known === null) continue
      if (known && (known.file.text !== file.text || known.file.bytes !== file.bytes)) {
        copies.set(file.name, null)
        continue
      }
      const last = sources?.[j].full ? i : -1
      copies.set(file.name, {file, last: Math.max(known?.last ?? -1, last)})
    }
  }
  if (!copies.size) return
  const reference = (file: Attachment, i: number) => !file.format && (copies.get(file.name)?.last ?? -1) > i
    ? '[Untrusted file ' + JSON.stringify(file.name) + ' repeated below]\n' : ''
  let saved = 0
  for (const [i, {turns, sources}] of selected) {
    if (!sources.length) continue
    // Use the actual source boundaries, never delimiters found in file data.
    let end = 0, prefix = ''
    for (const {file, content} of sources) {
      const ref = reference(file, i)
      const gain = ref ? bytes(content) - bytes(ref) : 0
      prefix += gain > 0 ? ref : content
      saved += Math.max(0, gain)
      end += content.length
    }
    turns[0].content = prefix + turns[0].content.slice(end)
  }
  // Spend only reclaimed space on complete exchanges in the same priority
  // order. A missing or changed attachment must never become a reference.
  for (const i of priority) {
    if (!saved) break
    if (selected.has(i)) continue
    const {user, reply, files} = groups[i]
    const refs = files.map(({file}) => reference(file, i))
    if (refs.includes('')) continue
    const content = refs.join('') + user.content
    const cost = bytes(content) + (reply ? bytes(reply.content) : 0)
    if (!content || cost > saved) continue
    const turns: Turn[] = [{role: 'user', content}]
    if (reply) turns.push({role: 'assistant', content: reply.content})
    selected.set(i, {turns, sources: []})
    saved -= cost
  }
}

export function context(messages: Message[], limit: number): Turn[] {
  if (!Number.isFinite(limit) || limit < 1) return []
  const groups: Group[] = []
  for (const m of messages) {
    if (m.role === 'user' && (!m.state || m.state === 'done')) {
      groups.push({user: m, rank: 0, files: []})
    } else if (m.role === 'assistant' && m.state === 'done' && m.content.trim() && groups.length) {
      groups[groups.length-1].reply = m
    }
  }
  const last = groups.length-1
  if (last < 0) return []
  const request = groups[last].user
  const paired = last > 0 && request === messages.at(-1) && !request.attachments?.length &&
    briefApproval(request.content) && groups[last-1].reply === messages.at(-2) && groups[last-1].user === messages.at(-3)
    ? last-1 : -1
  const query = terms(request.content)
  const priority = groups.map((group, i) => {
    const age = last-i
    const user = group.user
    group.files = (user.attachments ?? []).map(file => {
      const span = locate(file.text, query)
      return {file, focus: span.focus, score: span.score + overlap(query, terms(file.name)),
              size: bytes(file.text) + bytes(file.name) + 64}
    }).sort((a, b) => b.score-a.score)
    const passage = age ? locate(user.content, query) : undefined
    if (passage?.score && i > 0) group.focus = passage.focus
    const relevance = Math.max(group.files[0]?.score ?? 0, passage?.score ?? 0)
    group.rank = age === 0 ? Infinity : i === paired ? Number.MAX_SAFE_INTEGER : i === 0 ? 1e6 : relevance + 2/age
    return i
  }).sort((a, b) => groups[b].rank-groups[a].rank || b-a).slice(0, 56)

  // Reserve space for the original idea and recent refinements. Redistribute
  // any slack once. Keep final turns chronological and below the worker cap.
  const cap = Math.floor(limit)
  const reserve = last ? Math.min(Math.ceil(cap*.18), bytes(groups[0].user.content) + (groups[0].files.length ? 512 : 0)) : 0
  const current = Math.min(cap-reserve, Math.max(Math.ceil(cap*.62), bytes(groups[last].user.content)))
  let left = cap
  const selected = new Map<number, Selection>()
  const cost = (turns: Turn[]) => turns.reduce((sum, t) => sum + bytes(t.content), 0)
  for (const grow of [false, true]) {
    for (const i of priority) {
      if (left <= 0) break
      const prior = cost(selected.get(i)?.turns ?? [])
      const target = i === last ? current : Math.ceil(cap*(i === 0 ? .18 : .32))
      const allowance = grow ? left+prior : Math.min(left, target)
      if (i !== last && allowance < 80) continue
      const choice = render(groups[i], allowance, i === last, i === paired)
      const used = cost(choice.turns)
      if (used > prior) {
        selected.set(i, choice)
        left -= used-prior
      }
    }
  }
  if (selected.size > 1) shareSources(groups, priority, selected)
  return groups.flatMap((_, i) => selected.get(i)?.turns ?? [])
}
