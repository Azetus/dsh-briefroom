// A real DSH Web process drives Briefroom. Only the two paid endpoints are local.
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { strict as assert } from 'node:assert'

const [target, expected, playwright] = process.argv.slice(2)
if (!expected || !target || !existsSync(target)) {
  console.error('NOT VERIFIED: supply a DSH Desktop directory or npm CLI bin.js, the expected version and optionally a playwright-core directory.')
  process.exit(2)
}
const location = realpathSync(target)
const desktop = !location.endsWith('.js')
const exe = desktop ? join(location, 'DeepSeek Harness.exe') : process.execPath
const cli = desktop ? join(location, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js') : location
const args = ['--expose-internals', cli]
const parent = resolve('.dev-home')
mkdirSync(parent, {recursive:true})
const base = mkdtempSync(join(parent,'upstream-'))
const cwd = join(base,'package')
const home = join(base,'home')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(SystemRoot|WINDIR|COMSPEC|SYSTEMDRIVE|PATH|PATHEXT|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|USERNAME|USERDOMAIN|ProgramFiles.*|CommonProgramFiles.*|ProgramData|OS|LANG)$/i.test(key)))
Object.assign(env, {
  DSH_HOME:home, DSH_TELEMETRY_DISABLED:'1', ELECTRON_RUN_AS_NODE:'1', USERPROFILE:home, HOME:home,
  APPDATA:join(home,'Roaming'), LOCALAPPDATA:join(home,'Local'), XDG_CONFIG_HOME:join(home,'config'),
  TMP:join(home,'tmp'), TEMP:join(home,'tmp'), TMPDIR:join(home,'tmp'),
  npm_config_cache:join(home,'cache'), npm_config_offline:'true', PNPM_HOME:join(home,'pnpm'),
  npm_config_store_dir:join(home,'store'), pnpm_config_store_dir:join(home,'store'),
  DEEPSEEK_API_KEY:'sk-local-upstream-fixture', DEEPSEEK_SEARCH_BASE_URL:'http://127.0.0.1:1',
})
const opts = { cwd, env, windowsHide:true, stdio:['ignore','pipe','pipe'] }
const patch = join(base,'web.yml')
let web, entry, request, phase = 'target', starts = 0, fetched = 0, runId
const question = 'When? '+crypto.randomUUID()
const answer = 'Today. '+crypto.randomUUID()
const report = () => 'https://briefroom.example/'+runId
const story = {title:'Transit update', topic:'Transit', intro:'The pier has reopened.', details:['Ferries resume today.'],
  questions:['Where?', 'When?']}

// Speak the native Messages protocol. DSH must execute the actual tools and
// propagate their receipts. No generated text or assignment wording is matched.
function reply(res, model, tool, input, text = 'Finished.') {
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const id = crypto.randomUUID()
  const event = (type,data={}) => res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
  event('message_start',{message:{type:'message',role:'assistant',id,model,content:[],usage:{input_tokens:10,output_tokens:0}}})
  event('content_block_start',{index:0,content_block:tool ? {type:'tool_use',id,name:tool,input:{}} : {type:'text',text:''}})
  event('content_block_delta',{index:0,delta:tool ? {type:'input_json_delta',partial_json:JSON.stringify(input)} : {type:'text_delta',text}})
  event('content_block_stop',{index:0})
  event('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn'},usage:{output_tokens:8}})
  event('message_stop')
  res.end()
}

const backend = createServer(async (req,res) => {
  try {
    let raw=''
    for await (const part of req) raw+=part
    if (!req.url.endsWith('/messages') && !req.url.endsWith('/fetch')) {
      res.writeHead(404).end()
      return
    }
    const body = JSON.parse(raw)
    if (req.url.endsWith('/fetch')) {
      assert.equal(body.url,report())
      fetched++
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({content:story.intro}))
      return
    }
    if (phase==='reader question' && raw.includes(question)) return reply(res,body.model,null,null,answer)
    const editor = body.tools?.some(t=>t.name==='briefroom_publish')
    if (!runId && editor && (phase==='schedule' || phase==='scheduled publication')) {
      const {snapshot:{edition}}=await request()
      // Only Briefroom's pre-step handler can supply the newly assigned ID.
      if (edition?.configuration.slotId==='probe' && raw.includes(edition.id)) runId=edition.id
    }
    if (runId && editor && raw.includes(runId)) {
      const used = name => body.messages.some(m=>m.role==='assistant' && Array.isArray(m.content) &&
        m.content.some(block=>block.type==='tool_use' && block.name===name))
      if (!used('web_fetch')) {
        if (++starts===1) return reply(res,body.model,'web_fetch',{url:report()})
      } else if (!used('briefroom_publish')) {
        const sources = [{title:'Notice',publisher:'Port',href:report()}]
        return reply(res,body.model,'briefroom_publish',{runId,stories:[{...story,sources}]})
      }
    }
    reply(res,body.model)
  } catch {
    res.writeHead(500).end()
  }
})

async function start() {
  web=spawn(exe,[...args,'web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],opts)
  entry = await new Promise((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error('DSH Web did not start')),45000)
    timer.unref()
    web.once('error',fail)
    web.once('exit',code=>fail(Error('DSH Web exited '+code)))
    for(const input of [web.stdout,web.stderr]) createInterface({input}).on('line',line=>{
      const link=line.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)?.[1]
      if(link) { clearTimeout(timer); ok(new URL(link)) }
    })
  })
  const auth=await fetch(entry,{redirect:'manual',signal:AbortSignal.timeout(8000)})
  const cookie=auth.headers.getSetCookie()[0]?.split(';')[0]
  assert.ok(cookie,'DSH Web did not issue a local owner cookie')
  const send=async (route='api',body,starting=false)=>{
    const response=await fetch(entry.origin+'/briefroom/'+route,{
      method:body?'POST':'GET',headers:{cookie,'x-briefroom':'1','content-type':'application/json',origin:entry.origin},
      body:body && JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000),
    })
    const text=await response.text()
    if (starting && [404,503].includes(response.status)) return
    if (!text || !response.headers.get('content-type')?.includes('application/json')) {
      throw Error(route+' returned HTTP '+response.status+' without JSON')
    }
    const result=JSON.parse(text)
    if(!response.ok) throw Error(route+' '+response.status+': '+result.error)
    return result
  }
  // The Web listener can be ready before the plugin's async storage mount.
  // Retry only this initial read, never a submission.
  await waitFor(()=>send('api',undefined,true))
  return send
}

async function stop() {
  if(web?.pid && web.exitCode===null && !web.signalCode){
    const exit=once(web,'exit')
    web.kill()
    await exit
  }
}

async function checkReader() {
  if (!playwright) return console.log('NOT CHECKED reader UI (optional playwright-core directory omitted)')
  phase='browser setup'
  const {chromium}=createRequire(import.meta.url)(realpathSync(playwright))
  const browser=await chromium.launch({headless:true})
  try {
    phase='reader UI'
    const page=await browser.newPage()
    await page.route('**/*', route=>route.request().url().startsWith(entry.origin+'/') ? route.continue() : route.abort())
    await page.goto(entry.href+'#briefroom')
    await page.getByRole('log').getByText(answer,{exact:true}).first().waitFor({timeout:15000})
    console.log('PASS reader UI displays the restored answer')
  } finally {
    await browser.close()
  }
}

async function waitFor(read) {
  const deadline=Date.now()+30000
  do {
    const value=await read()
    if(value) return value
    await sleep(150)
  } while(Date.now()<deadline)
  throw Error('Timeout waiting for '+phase+' (first steps '+starts+', pages '+fetched+')')
}

async function verify() {
  for(const dir of [cwd,env.APPDATA,env.LOCALAPPDATA,env.TMP,join(home,'Documents')]) mkdirSync(dir,{recursive:true})
  const version=execFileSync(exe,[...args,'--version'],{...opts,encoding:'utf8',timeout:15000}).trim()
  console.log('DSH',version,'from',location,'expected',expected)
  if(version!==expected) throw Error('Target version mismatch')
  await import('./build.mjs')
  for(const file of ['lib','guidance','skills','package.json','cordis.patch.yml'])cpSync(file,join(cwd,file),{recursive:true})
  backend.listen(0,'127.0.0.1')
  await once(backend,'listening')
  const endpoint=env.DEEPSEEK_BASE_URL='http://127.0.0.1:'+backend.address().port
  writeFileSync(patch,`- id: workspace-controller
  config:
    documentsDirectory: ${JSON.stringify(join(home,'Documents'))}
- id: web
  config:
    fetchProvider: deepseek-fetch-api
- id: web-deepseek-api
  config:
    fetchBaseURL: ${endpoint}
- id: agent-default-model
  config:
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: high
`)
  phase='isolated registration'
  execFileSync(exe,[...args,'plugin','--profile','web','add','link:.','--offline','--ignore-scripts'],{...opts,timeout:90000})
  assert.equal(realpathSync(join(home,'profiles/web/node_modules/dsh-briefroom')),realpathSync(cwd))
  phase='Web mount'
  request=await start()
  assert.deepEqual((await request()).snapshot.issues,[])
  console.log('PASS Web API mounted')
  const settings=async body=>(await request('settings',body)).document
  await settings({version:(await settings()).version,global:{maxSubagents:0}})
  phase='edition'
  runId=crypto.randomUUID()
  await request('api',{action:'generate',id:runId})
  const issue=await waitFor(async()=>{
    const {snapshot:{edition,issues}}=await request()
    if(edition?.error) throw Error(edition.error)
    if(edition?.status==='completed')return issues[0]
  })
  assert.equal(issue.id,runId)
  assert.equal(starts,1)
  assert.equal(fetched,1)
  assert.equal(issue.stories[0].sources[0].href,report())
  console.log('PASS native web_fetch and briefroom_publish')
  runId=null
  phase='reader question'
  const id=crypto.randomUUID()
  const storyIds=[issue.stories[0].id]
  await request('api',{action:'ask',id,input:{issueId:issue.id,storyIds,after:1,question}})
  const exchange=await waitFor(async()=>{
    const item=(await request()).snapshot.exchanges.find(item=>item.id===id)
    if(item?.error) throw Error(item.error)
    return item?.status==='completed' && item
  })
  assert.equal(exchange.answer,answer)
  assert.equal(exchange.issueId,issue.id)
  assert.deepEqual(exchange.storyIds,storyIds)
  assert.ok(exchange.sessionId && exchange.sessionId!==issue.sessionId)
  console.log('PASS session delivery and final answer')
  phase='storage'
  await stop()
  request=await start()
  const restored=(await request()).snapshot
  assert.equal(restored.issues[0]?.id,issue.id)
  assert.equal(restored.exchanges.find(item=>item.id===id)?.answer,answer)
  console.log('PASS reopened storage')
  await checkReader()

  // Native run-now constructs the reminder with DSH's own formatter, then
  // dispatches it through the real inbox. Do not copy the frame into a fixture.
  phase='schedule'
  starts=0
  fetched=0
  const slot={id:'probe',name:'Probe',time:new Date(Date.now()+3600000).toISOString().slice(11,16),
    timeZone:'UTC',days:[1,2,3,4,5,6,7],overrides:{}}
  const draft=await settings({version:(await settings()).version,slots:[slot]})
  const bound=await settings({version:draft.version,slotId:slot.id,action:'enable'})
  const taskId=bound.slots[0].schedule?.id
  assert.ok(taskId,'Native task missing')
  await settings({version:bound.version,slotId:slot.id,action:'run'})
  const job=await waitFor(async()=>{
    const {snapshot:{edition}}=await request()
    return edition?.configuration.slotId===slot.id && edition
  })
  assert.equal(job.configuration.coverage?.[0]?.taskId,taskId)
  console.log('PASS native reminder recognized for the bound slot')
  phase='scheduled publication'
  const scheduled=await waitFor(async()=>{
    const {snapshot:{edition,issues}}=await request()
    if(edition?.error) throw Error(edition.error)
    if(edition?.status==='completed')return issues.filter(i=>i.slotId===slot.id)
  })
  assert.equal(runId,job.id)
  assert.equal(starts,1)
  assert.equal(fetched,1)
  assert.equal(scheduled.length,1)
  assert.equal(scheduled[0].id,job.id)
  assert.equal(scheduled[0].stories[0].sources[0].href,report())
  assert.notEqual(scheduled[0].sessionId,issue.sessionId)
  const delivery=(await request('settings')).deliveries.probe
  assert.equal(delivery.status,'published')
  assert.equal(delivery.runId,job.id)
  console.log('PASS scheduled first step and single publication')
}

try {
  await verify()
} catch(error) {
  const setup=['target','isolated registration','browser setup'].includes(phase)
  const reason=error.message.split('\n')[0].replace(/\?token=\S+/g,'').slice(0,200)
  console.error(setup?'NOT VERIFIED:':'FAIL:',phase,reason,error.code??'')
  process.exitCode=setup ? 2 : 1
} finally {
  await stop()
  backend.close()
  backend.closeAllConnections()
  if(dirname(base)===parent && base.startsWith(join(parent,'upstream-')))rmSync(base,{recursive:true,force:true,maxRetries:3})
}
