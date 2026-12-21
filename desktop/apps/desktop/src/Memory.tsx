import { useRef } from 'react'
import { ArrowUpRight, ChevronDown, CircleAlert, CircleCheck, NotebookPen, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { words } from './copy'
import type { Fact, Locale } from './engine'
import { PageButtons, PageNotice, useHistoryPage, type PageRequest, type PageResult } from './HistoryPage'
import './memory.css'

type Props = {
  facts: Fact[]
  more?: boolean
  pageMemory?: (params: PageRequest) => Promise<PageResult<Fact> | undefined>
  locale: Locale
  disabled: boolean
  onAdd: () => void
  onForget: (fact: Fact) => void
  onEdit: (fact: Fact) => void
  onTask: (id: string) => void
}

const labels = {
  en: {
    search: 'Search memory', placeholder: 'Text or filename', source: 'Filter by source',
    all: 'All', verified: 'Verified', notes: 'Notes', user: 'Your note', unknown: 'Unverified',
    edit: 'Edit note', open: 'Open task', patch: 'Patch', empty: 'No matching records',
    clear: 'Clear filters',
  },
  he: {
    search: 'חיפוש בזיכרון', placeholder: 'טקסט או שם קובץ', source: 'סינון לפי מקור',
    all: 'הכול', verified: 'מאומתים', notes: 'הערות', user: 'הערה אישית', unknown: 'לא אומת',
    edit: 'עריכת הערה', open: 'פתיחת המשימה', patch: 'תיקון', empty: 'לא נמצאו רשומות מתאימות',
    clear: 'ניקוי הסינון',
  },
}

const normalize = (text: string) => text.normalize('NFC').toLowerCase()

export function Memory({facts, locale, disabled, onAdd, ...actions}: Props) {
  const t = words(locale)
  const searchable = facts.length >= 4 || !!actions.more
  return <section className="knowledge" aria-label={t.knowledge}>
    <div className="row category">
      <h4>{t.knowledge}</h4>
      <button type="button" className="icon" disabled={disabled} title={t.add} aria-label={t.add} onClick={onAdd}>
        <Plus size={17} aria-hidden/>
      </button>
    </div>
    {!facts.length
      ? <><h3>{t.noNotes}</h3><p>{t.noNotesText}</p></>
      : <Entries key={searchable ? 'filterable' : 'compact'} facts={facts} searchable={searchable}
          locale={locale} disabled={disabled} {...actions}/>}
  </section>
}

function Entries({facts, searchable, locale, disabled, onForget, onEdit, onTask, more, pageMemory}:
  Omit<Props, 'onAdd'> & {searchable: boolean}) {
  const page = useHistoryPage(facts, more, pageMemory)
  const activeFilter = useRef<HTMLButtonElement>(null)
  const {query,filter} = page
  const t = words(locale)
  const l = labels[locale]
  const terms = normalize(query).split(/\s+/).filter(Boolean)
  const visible = page.remote ? page.rows : facts.filter(fact => {
    if (filter === 'verified' && fact.source !== 'verified-tool') return false
    if (filter === 'notes' && fact.source !== 'user') return false
    if (!terms.length) return true
    const text = normalize(fact.source === 'verified-tool'
      ? [fact.text, fact.target, fact.test_name, fact.regression_name, fact.artifact].join(' ') : fact.text)
    return terms.every(term => text.includes(term))
  })
  return <>
    {searchable && <div className="memoryTools">
      <label className="memorySearch">
        <Search size={15} aria-hidden/>
        <input type="search" dir="auto" aria-label={l.search} placeholder={l.placeholder}
          autoComplete="off" spellCheck={false} value={query} onChange={e => page.search(e.target.value)}
          aria-invalid={page.tooLong || undefined}
          onKeyDown={e => {
            if (e.key === 'Escape' && query && !e.nativeEvent.isComposing) {
              e.preventDefault()
              page.search('')
            }
          }}/>
        {!more && <span role="status" dir="ltr">{visible.length} / {facts.length}</span>}
      </label>
      <div className="memoryFilters" role="group" aria-label={l.source}>
        {(['all','verified','notes'] as const).map(kind =>
          <button key={kind} type="button" ref={filter === kind ? activeFilter : null}
            onClick={() => page.select(kind)} aria-pressed={filter === kind}>
            {l[kind]}
          </button>)}
      </div>
    </div>}
    <PageNotice page={page} locale={locale}/>
    {!visible.length && !page.blocked && <div className="memoryEmpty">
      <p role="status">{l.empty}</p>
      <button type="button" className="textLink" onClick={page.clear}>{l.clear}</button>
    </div>}
    <PageButtons page={page} locale={locale} kind="memory" onMove={() => activeFilter.current?.focus()}/>
    <div className="memoryList" key={[page.number,filter,query].join('-')} aria-busy={page.loading||page.refreshing}>
      {visible.map(fact => {
        const verified = fact.source === 'verified-tool'
        const personal = fact.source === 'user'
        const task = verified && fact.task_id
        const SourceIcon = verified ? CircleCheck : personal ? NotebookPen : CircleAlert
        return <details key={fact.id}>
          <summary>
            <span className="memoryTop">
              <span className={verified ? 'memoryBadge checked' : personal ? 'memoryBadge' : 'memoryBadge unverified'}>
                <SourceIcon size={13} aria-hidden/>
                {verified ? (locale === 'he' ? 'מאומת' : l.verified) : personal ? l.user : l.unknown}
              </span>
              {verified && fact.target && <bdi dir="ltr" title={fact.target}>{fact.target}</bdi>}
              <ChevronDown className="memoryChevron" size={15} aria-hidden/>
            </span>
            <span className="memoryText" dir={verified&&fact.test_name ? undefined : 'auto'}>
              {verified&&fact.test_name&&fact.artifact
                ? locale==='he'
                  ? <>{fact.regression_name?'הבדיקות':'הבדיקה'} <bdi dir="ltr">{fact.test_name}</bdi>
                      {fact.regression_name&&<> ו־<bdi dir="ltr">{fact.regression_name}</bdi></>}
                      {fact.regression_name?' עברו בגרסה ':' עברה בגרסה '}<bdi dir="ltr">{fact.artifact.slice(0,12)}</bdi>.</>
                  : <><bdi dir="ltr">{fact.test_name}</bdi>
                      {fact.regression_name&&<> and <bdi dir="ltr">{fact.regression_name}</bdi></>} passed on revision <bdi dir="ltr">{fact.artifact.slice(0,12)}</bdi>.</>
                : fact.text}
            </span>
          </summary>
          {verified && (fact.attempt != null || fact.artifact) && <div className="memoryOrigin">
            {fact.attempt != null && <span>{t.attempt} <bdi>{fact.attempt}</bdi></span>}
            {fact.artifact && <span>{l.patch} <code dir="ltr" title={fact.artifact}>{fact.artifact.slice(0,12)}</code></span>}
          </div>}
          <div className="memoryActions">
            {task && <button type="button" disabled={page.blocked} onClick={() => onTask(task)} title={task}>
              <ArrowUpRight size={14} aria-hidden/>{l.open}
            </button>}
            {personal && <button type="button" disabled={disabled||page.blocked} onClick={() => onEdit(fact)}>
              <Pencil size={14} aria-hidden/>{l.edit}
            </button>}
            <button type="button" className="memoryForget" disabled={disabled||page.blocked} onClick={() => onForget(fact)}>
              <Trash2 size={14} aria-hidden/>{t.forget}
            </button>
          </div>
        </details>
      })}
    </div>
  </>
}
