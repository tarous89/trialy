import test from 'node:test'
import assert from 'node:assert/strict'
import {buildApp} from '../../app/server/src/ops/build.js'
import {valuesMessage} from '../../app/server/src/db/values.js'

test('PostgreSQL accepts escaped JS text and refuses actual zero bytes',()=>{
  assert.doesNotThrow(()=>valuesMessage({script:'const r=/\\u0000/'}))
  for(const prefix of ['','\\','\\\\'])assert.throws(()=>valuesMessage({text:prefix+'\0'}),/zero byte/)
})

test('native packages resolve only the version files, kit and approved dependencies',async()=>{
  const files={
    'index.html':'<link rel="stylesheet" href="app.css"><div id="root"></div><script src="src/main.tsx"></script>',
    'app.css':'@import "@trialagents/kit.css"; body {background:url(./icon.svg)}',
    'icon.svg':'<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    'src/main.tsx':"import {createRoot} from 'react-dom/client';import {format} from 'date-fns';import {Star} from 'lucide-react';import {BarChart} from 'recharts';import htm from 'htm';import api from '@trialagents/app'; console.log(format,htm,api);createRoot(document.querySelector('#root')).render(<BarChart><Star/></BarChart>)",
  }
  const {document,source}=await buildApp(files,'index.html')
  assert.deepEqual(JSON.parse(source),files)
  assert.match(document,/trialagents-kit/)
  assert.match(document,/data:image\/svg/)
  assert.doesNotMatch(document,/<script src=/)
  assert.doesNotThrow(()=>valuesMessage({document}))
  for(const path of ['node:fs','./missing','https://example.invalid/a','../../package.json']){
    await assert.rejects(buildApp({'main.js':"import '"+path+"'"},'main.js'),/Allowed imports|Missing app file/)
  }
  await assert.rejects(buildApp(Object.fromEntries(Array.from({length:201},(_,i)=>[i+'.js','true'])),'0.js'),/200 files/)
})
