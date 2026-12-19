// Injected before untrusted scripts. The host chooses the app, workspace,
// version and operation. The frame can only supply SDK arguments.
export const sdk = `<script>
(() => {
  const waiting = new Map(), listeners = new Set()
  let sequence = 0
  const send = message => parent.postMessage(message, '*')
  addEventListener('message', e => {
    if (e.source !== parent || !e.data) return
    const m = e.data
    if (m.type === 'ping') return send({type:'pong', id:m.id})
    if (m.type === 'data') {
      for (const listener of listeners) queueMicrotask(() => listener())
      return
    }
    if (m.type !== 'result') return
    const entry = waiting.get(m.id)
    if (!entry) return
    waiting.delete(m.id)
    clearTimeout(entry.timer)
    if (m.error) entry.reject(Object.assign(new Error(m.error.message), {code:m.error.code}))
    else entry.resolve(m.value)
  })
  const call = (method, ...args) => new Promise((resolve,reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('The app request timed out.')) }, 30000)
    waiting.set(id, {resolve,reject,timer})
    send({type:'call', id, method, args})
  })
  // Phase 3 apps can detect missing services without sending payloads to the host.
  const unavailable = () => Promise.reject(Object.assign(new Error('This capability is unavailable'), {code:'capability_unavailable'}))
  window.trialagents = Object.freeze({
    documents: { list:unavailable, search:unavailable, text:unavailable, quote:unavailable, upload:unavailable },
    connectors: { list:unavailable, call:unavailable },
    email: { send:unavailable },
    exchange: new Proxy({}, {get: (_, key) => key === 'then' ? undefined : unavailable}),
    me: async () => ({...await call('me'), viewport:{width:innerWidth,height:innerHeight}}),
    schema: () => call('schema'),
    notice: (kind, message) => call('notice',kind,message),
    navigate: route => call('navigate',route),
    openRecord: (role,id) => call('openRecord',role,id),
    on: (event,fn) => {
      if(event!=='data'||typeof fn!=='function') throw Error('Expected a data listener')
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    query: (role,q={}) => call('query',role,q),
    queryMany: items => call('queryMany',items),
    aggregate: (role,a) => call('aggregate',role,a),
    save: (changes,options={}) => call('save',changes,options),
    undo: {list: () => call('undo.list'), run: id => call('undo.run',id)},
    state: {get: () => call('state.get'), set: value => call('state.set',value)}
  })
})()
</script>`
