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
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('The app request timed out.')) }, method==='connectors.call'?130000:method==='documents.upload'||method.startsWith('exchange.')?600000:30000)
    waiting.set(id, {resolve,reject,timer})
    send({type:'call', id, method, args})
  })
  // The host checks both the manifest and the app that owns the group.
  const unavailable = () => Promise.reject(Object.assign(new Error('This capability is unavailable'), {code:'capability_unavailable'}))
  window.trialagents = Object.freeze({
    documents: {
      list: (options={})=>call('documents.list',options),
      search: query=>call('documents.search',typeof query==='string'?{query}:query),
      text: (versionId,offset=0)=>call('documents.text',{versionId,offset}),
      quote: (versionId,quote)=>call('documents.quote',{versionId,quote}),
      upload: context=>call('documents.upload',context)
    },
    connectors: { list:()=>call('connectors.list'),call:(id,op,params={},options={})=>call('connectors.call',id,op,params,options) },
    email: { send:message=>call('email.send',{...message,requestKey:message.requestKey||crypto.randomUUID()}) },
    exchange: new Proxy({}, {get: (_, key) => typeof key!=='string'||key==='then'?undefined:(input={})=>call('exchange.'+key,input)}),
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
