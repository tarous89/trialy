import { hostName, openLink, request, useLoad, websiteUrl, type Json, type View } from './client.js'
import { Back, Empty, Loading, Problem, Tag, when } from './parts.js'

const STATE: Record<string, string> = { invited: 'Not opened yet', opened: 'Opened', submitted: 'Submitted', closed: 'Closed', revoked: 'Access ended', expired: 'Deadline passed', draft: 'Draft saved' }
const words = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replaceAll('_', ' ') : '')
const TABS = { recipients: 'Recipients', messages: 'Messages', submissions: 'Responses', emails: 'Emails' }
const who = (e: Json) => e.recipientName || e.recipientEmails?.[0] || 'Recipient'

export function Exchange({ v, go }: { v: View; go: (v: Json) => void }) {
  const w = v.workspace!
  const { data, error, reload } = useLoad(() => request(w, 'list_exchanges', v.groupId ? { groupId: v.groupId } : { offset: v.offset ?? 0 }), [w, v.groupId, v.offset])
  if (error) return <Problem error={error} retry={reload} />
  if (!data) return <Loading />
  const group = v.groupId && data.groups.find((g: Json) => g.id === v.groupId)
  if (group) return <Group v={v} go={go} group={group} />
  return (
    <section>
      <h1>Exchange</h1>
      <p className="quiet">Requests and rooms shared with people outside your team.</p>
      {v.groupId && <Problem error={{ message: 'This group is not available to you.' }} />}
      {data.groups.map((g: Json) => (
        <button className="row" key={g.id} onClick={() => go({ screen: 'exchange', groupId: g.id })}>
          <span>
            <b>{g.title}</b>
            <small>
              {g.kind === 'room' ? 'Room' : 'Request'} · {g.exchanges.length === 1 ? '1 recipient' : g.exchanges.length + ' recipients'}
            </small>
          </span>
          {g.archived && <Tag>Archived</Tag>}
        </button>
      ))}
      {!data.groups.length && <Empty>No requests or rooms yet. Apps such as CRO Selection and Data Room create them.</Empty>}
      <div className="pages">{data.nextOffset != null && <button onClick={() => go({ screen: 'exchange', offset: data.nextOffset })}>Older</button>}</div>
    </section>
  )
}

const OPS: Record<string, string> = { messages: 'list_exchange_messages', submissions: 'list_exchange_submissions', emails: 'read_exchange_emails' }
function Group({ v, go, group }: { v: View; go: (v: Json) => void; group: Json }) {
  const w = v.workspace!,
    tab: keyof typeof TABS = v.tab ?? 'recipients',
    offset = v.offset ?? 0
  const { data, error, reload } = useLoad(() => (OPS[tab] ? request(w, OPS[tab], { groupId: group.id, offset }) : Promise.resolve({ rows: [] })), [w, group.id, tab, offset])
  const items: Json[] = (data as Json)?.[tab] ?? []
  return (
    <section>
      <Back go={() => go({ screen: 'exchange' })}>Exchange</Back>
      <h1>{group.title}</h1>
      {group.summary && <p>{group.summary}</p>}
      <div className="chips" role="group" aria-label="Exchange view">
        {Object.entries(TABS).map(([k, label]) => (
          <button key={k} aria-pressed={tab === k} onClick={() => go({ screen: 'exchange', groupId: group.id, tab: k })}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'recipients' &&
        group.exchanges.map((e: Json) => (
          <article key={e.id}>
            <header>
              <b>{who(e)}</b>
              <Tag>{STATE[e.status.state] ?? words(e.status.state)}</Tag>
            </header>
            <p className="quiet">
              {[e.recipientCompany, e.recipientEmails.join(', ')].filter(Boolean).join(' · ')}
              <br />
              {e.revokedAt ? 'Access ended ' + when(e.revokedAt) : 'Access until ' + when(e.expiresAt)}
              {e.status.submitted && ' · submitted ' + when(e.status.submitted.at)}
              {e.status.unreadMessages > 0 && ' · ' + e.status.unreadMessages + ' unread'}
            </p>
          </article>
        ))}
      {tab === 'recipients' && !group.exchanges.length && <Empty>No recipients yet.</Empty>}
      <Problem error={error} retry={reload} />
      {!data && !error && <Loading />}
      {tab === 'messages' &&
        items.map((m) => (
          <article key={m.id}>
            <header>
              <b>{m.author === 'recipient' ? m.recipientName : 'Your team'}</b>
              <small className="inline">{when(m.createdAt)}</small>
            </header>
            <small>{m.kind === 'clarification' ? 'To every recipient' : m.author === 'recipient' ? 'Private' : 'To ' + (m.recipientName || 'recipient')}</small>
            {m.question && <p className="quiet">Question: {m.question}</p>}
            <p className="text">{m.body}</p>
          </article>
        ))}
      {tab === 'submissions' &&
        items.map((s) => (
          <article key={s.id}>
            <header>
              <b>{s.recipientName}</b>
              <Tag>{s.accepted ? 'Accepted' : 'Not reviewed'}</Tag>
            </header>
            <small>
              Version {s.version} · {when(s.submittedAt)}
            </small>
            <dl>
              {Object.entries(s.data ?? {}).map(([k, x]) => (
                <div key={k}>
                  <dt>{words(k)}</dt>
                  <dd>{typeof x === 'object' ? JSON.stringify(x) : String(x)}</dd>
                </div>
              ))}
            </dl>
            {s.files?.length > 0 && <p className="quiet">Files: {s.files.map((f: Json) => f.filename).join(', ')}</p>}
          </article>
        ))}
      {tab === 'emails' &&
        items.map((m) => (
          <article key={m.id}>
            <header>
              <b>{m.subject}</b>
              <Tag>{words(m.status)}</Tag>
            </header>
            <p className="quiet">
              To {m.to} · {words(m.emailType)} · {m.sentAt ? 'sent ' + when(m.sentAt) : 'created ' + when(m.createdAt)}
              {m.diagnostic && <> · {m.diagnostic}</>}
            </p>
          </article>
        ))}
      {data && tab !== 'recipients' && !items.length && <Empty>Nothing here yet.</Empty>}
      <div className="pages">{(data as Json)?.nextOffset != null && <button onClick={() => go({ ...v, offset: (data as Json).nextOffset })}>Older</button>}</div>
      <p className="quiet">
        {hostName === 'Claude' ? 'Ask Claude to draft or send a reply. Changes to access and files wait for your approval.' : 'Reply and change access in the app on the website.'}
      </p>
      <button onClick={() => openLink(websiteUrl({ ...v, screen: 'exchange' }, group))}>Open on website</button>
    </section>
  )
}
