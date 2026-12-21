import test from 'node:test'
import assert from 'node:assert/strict'
import { activationCheck, databaseGuard, platformLogin } from '../../app/server/src/db/activation.js'
import { closeHost, host } from './host.js'

const production = { RENDER_SERVICE_ID: 'test', PLATFORM_DATABASE_HIGH_WATER_BYTES: '1000' }
const safe = { isolation_ok:true, search_ok:true, logging_ok:true, bytes:'999' }
const unavailable = { status:503, code:'unavailable', message:'Platform is temporarily unavailable.' }

test('managed logging is explicit, preserves isolation and rechecks the shared disk within two seconds', async () => {
  const env = {...production, PLATFORM_DATABASE_LOG_POLICY:'render-managed'}
  const row = {...safe,logging_ok:false,managed_logging_ok:true}
  await assert.rejects(activationCheck(async()=>[row],production)(),unavailable)
  await assert.rejects(activationCheck(async()=>[row],{...env,PLATFORM_DATABASE_HIGH_WATER_BYTES:'2147483649'})(),unavailable)
  for (const change of [{managed_logging_ok:false},{isolation_ok:false},{search_ok:false},{bytes:'1000'}]) {
    await assert.rejects(activationCheck(async()=>[{...row,...change}],env)(),unavailable)
  }
  let now=0
  const check=activationCheck(async()=>[row],env,()=>now)
  await check()
  now=2000
  row.bytes='1000'
  await assert.rejects(check(),unavailable)
})

test('a Platform-only login cannot silently change the target, transport or existing identity', () => {
  const main='postgres://shared:mock@127.0.0.1:15432/control?sslmode=require'
  const valid=main.replace('shared:mock','dedicated:marker')
  assert.equal(platformLogin({DATABASE_URL:main}),undefined)
  assert.equal(platformLogin({DATABASE_URL:main,PLATFORM_DATABASE_URL:valid}),valid)
  for(const other of ['', 'bad marker', main, main.replace('shared','%73hared'),valid.replace('control','elsewhere'),
    valid.replace('127.0.0.1','localhost'),valid.replace('15432','5432'),valid.replace('require','disable'),
    valid+'&host=localhost',valid+'&sslmode=disable',valid+'&options=foo',valid.replace(':marker','')]){
    assert.throws(()=>platformLogin({DATABASE_URL:main,PLATFORM_DATABASE_URL:other}),unavailable)
  }
})

test('a missing or malformed production ceiling never opens the database', async () => {
  let calls = 0
  const run = async () => { calls++; return [safe] }
  await activationCheck(run,{})()
  for (const cap of [undefined, '', '0', '-1', '1e10', '100 GB', ' 2000', '2000.0']) {
    await assert.rejects(activationCheck(run,{RENDER:'true',PLATFORM_DATABASE_HIGH_WATER_BYTES:cap})(),unavailable)
  }
  assert.equal(calls,0)
})

test('coalesce concurrent checks, reject at the boundary, recheck after recovery and redact faults', async () => {
  let now=0, calls=0
  let row:typeof safe|undefined = safe
  const check=activationCheck(async () => {
    calls++
    if (!row) throw Error('private database marker')
    return [row]
  },production,()=>now)
  await Promise.all(Array.from({length:50},()=>check()))
  assert.equal(calls,1)
  for(const entry of [{bytes:'1000'},{bytes:'1001'},{bytes:'bad'},{isolation_ok:false},{search_ok:false},{logging_ok:false},null]){
    now+=30000
    row=entry ? {...safe,...entry} : undefined
    await assert.rejects(check(),unavailable)
    const n:number=calls
    await assert.rejects(check(),unavailable)
    assert.equal(calls,n)
  }
  row=safe
  now+=5000
  await check()
})

test('the real probe is read-only and leaves sibling connection settings unchanged',async t=>{
  t.after(closeHost)
  const {db}=await host()
  const settings="select current_setting('log_min_duration_statement') as slow,current_setting('log_parameter_max_length') as params,current_setting('log_error_verbosity') as verbosity"
  const before=await db.run(settings)
  let result:Record<string,unknown>|undefined
  const check=activationCheck(async (sql:string)=>{
    const rows=await db.transaction(async tx=>{
      await tx.unsafe('set transaction read only')
      return tx.unsafe(sql)
    })
    result=rows[0]
    return rows
  },production)
  await assert.rejects(check(),unavailable)
  assert.equal(result?.isolation_ok,true)
  assert.equal(result?.search_ok,true)
  assert.equal(typeof result?.logging_ok,'boolean')
  assert.ok(Number(result?.bytes)>1000)
  await assert.rejects(databaseGuard(db,production)(),unavailable)
  assert.deepEqual(await db.run(settings),before)
})
