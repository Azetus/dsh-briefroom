import test from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { prepareEdition } from '../src/host/edition-environment.ts'
import { defaults } from '../src/settings.ts'
import type { ModelRef, SettingsFields } from '../src/settings.ts'

type Selection = ModelRef & { reasoningEffort?: string }

function fixture() {
  const current = { provider:'deepseek-official', model:'pro', reasoningEffort:'max' }
  const hostDefault = Object.freeze({ ...current })
  const log: string[] = []
  const selected: Selection[] = []
  const agent = {
    session:{ header:{ origin:'user' } }, status:'idle',
    model:{ select(choice: Selection) { log.push('select'); selected.push(choice) } },
  }
  const state = { enabled:false, boardTool:true, delegateTool:true, spawn:true, depth:2, running:0 }
  const services = {
    llm:{
      listProviders:()=>[{id:current.provider}],
      listModels:async()=>[{id:'deepseek-flash'},{id:'pro'},{id:'simple'}],
      async resolveModelInfo(_provider:string, model:string) {
        return model==='simple' ? {} : {reasoning:{efforts:[{id:'high'},{id:'low'},{id:'max'}],defaultEffort:'low'}}
      },
      async resolveCallConfig(choice:Selection) { log.push('validate'); return choice },
    },
    agentDefaultModel:{ currentSelection:()=>hostDefault },
    subagents:{
      getProvider:(name:string)=>name==='spawn' && state.spawn,
      resolveMaxDepth:()=>state.depth,
      capacityOf:(editor:unknown)=>{assert.equal(editor,agent); return {running:state.running,limit:2}},
    },
    agentTeams:{
      async setEnabled(editor:unknown,enabled:boolean) {
        assert.equal(editor,agent)
        log.push(enabled?'on':'off')
        state.enabled=enabled
      },
      isEnabled:()=>state.enabled,
    },
  }
  const missing = new Set<keyof typeof services>()
  const ctx = {
    get:(name:keyof typeof services)=>missing.has(name)?undefined:services[name],
    agents:{get:(id:string)=>id==='editor'?agent:undefined},
    tools:{getAll:()=>[
      ...(state.delegateTool?[{name:'subagent'}]:[]),
      ...(state.enabled && state.boardTool?[{name:'team_task_create'}]:[]),
    ]},
  } as unknown as Context
  const prepare = (fields:Partial<SettingsFields>={}, signal=new AbortController().signal)=>
    prepareEdition(ctx,'editor',{...defaults,...fields},signal)
  return {prepare,agent,services,missing,state,log,selected,current}
}

test('采编提前验证模型，仅设置根会话及其任务板，保留原生默认选择',async()=>{
  const f=fixture()
  assert.deepEqual(await f.prepare(),{...defaults.model,effort:'high',delegate:true,board:true})
  assert.deepEqual(f.log,['validate','select','on'])
  assert.deepEqual(f.selected,[{...defaults.model,reasoningEffort:'high'}])
  assert.deepEqual(f.services.agentDefaultModel.currentSelection(), f.current)
  assert.deepEqual(await f.prepare({team:false}),{...defaults.model,effort:'high',delegate:true,board:false})
  assert.equal(f.state.enabled,false)
  assert.equal(f.log.at(-1),'off')
})

test('0 人关闭本期任务板且不误报服务缺失，下一期仍可按原设置启用',async()=>{
  const f=fixture()
  f.state.enabled=true
  f.missing.add('subagents')
  assert.deepEqual(await f.prepare({maxSubagents:0}),{...defaults.model,effort:'high',delegate:false,board:false})
  assert.equal(f.state.enabled,false)
  assert.equal(f.log.at(-1),'off')
  f.missing.clear()
  for(const maxSubagents of [null,8]) {
    assert.deepEqual(await f.prepare({maxSubagents}),{...defaults.model,effort:'high',delegate:true,board:true})
  }
})

test('跟随 DSH 时使用全局档位，显式指定模型时空档位表示模型自身默认',async()=>{
  const {prepare,current,selected,missing}=fixture()
  await prepare({model:null,effort:null})
  await prepare({model:null,effort:'high'})
  missing.add('agentDefaultModel')
  const explicit={provider:current.provider,model:current.model}
  await prepare({model:explicit,effort:null})
  const simple={provider:current.provider,model:'simple'}
  const env=await prepare({model:simple,effort:null})
  assert.deepEqual(selected,[current,{...current,reasoningEffort:'high'},{...explicit,reasoningEffort:'low'},simple])
  assert.equal('effort' in env,false)
  await assert.rejects(prepare({model:null}),/默认模型/)
})

test('未知提供方、模型、档位或不通的路由均停止，不能偷偷改用默认值',async()=>{
  const f=fixture()
  await assert.rejects(f.prepare({model:{provider:'bad',model:'pro'}}),/提供方/)
  await assert.rejects(f.prepare({model:{provider:f.current.provider,model:'bad'}}),/采编模型/)
  await assert.rejects(f.prepare({effort:'unknown'}),/思考强度/)
  await assert.rejects(f.prepare({model:{provider:f.current.provider,model:'simple'}}),/思考强度/)
  f.services.llm.resolveCallConfig=async()=>{throw new Error('route down')}
  await assert.rejects(f.prepare(),/route down/)
  f.missing.add('llm')
  await assert.rejects(f.prepare(),/模型服务/)
  assert.deepEqual(f.log,[])
  assert.deepEqual(f.selected,[])
})

test('提供方查询滞留时可直接取消，迟到的回执或主编状态变更不会覆盖会话',async()=>{
  const f=fixture()
  const stop=new AbortController()
  let release!:()=>void
  const pending=new Promise<void>(resolve=>{release=resolve})
  f.services.llm.listModels=async()=>{await pending; return [{id:'deepseek-flash'}]}
  const task=f.prepare({},stop.signal)
  stop.abort()
  await assert.rejects(task,{name:'AbortError'})
  release()
  f.agent.status='running'
  await assert.rejects(f.prepare(),/会话已变更/)
  f.agent.session.header.origin='subagent'
  await assert.rejects(f.prepare(),/主编会话/)
  assert.deepEqual(f.selected,[])
  assert.equal(f.state.enabled,false)
})

test('没有任务板插件或无法开启团队时保留普通委派并关闭残余团队模式',async()=>{
  for (const fault of ['service','tool','flush']){
    const f=fixture()
    if(fault==='service') f.missing.add('agentTeams')
    if(fault==='tool') f.state.boardTool=false
    if(fault==='flush'){
      const set=f.services.agentTeams.setEnabled
      f.services.agentTeams.setEnabled=async(agent,enabled)=>{
        await set(agent,enabled)
        if(enabled) throw new Error('flush failed')
      }
    }
    const env=await f.prepare()
    assert.equal(env.delegate,true)
    assert.equal(env.board,false)
    assert.match(env.notice!,/任务板不可用/)
    assert.equal(f.state.enabled,false)
  }
})

test('委派后端、工具、深度或容量不足时提示单人采编，缺少整个协作组合也能运行',async()=>{
  for(const patch of [{spawn:false},{delegateTool:false},{depth:0},{running:2},null]){
    const f=fixture()
    if(patch) Object.assign(f.state,patch,{enabled:true})
    else {f.missing.add('subagents'); f.missing.add('agentTeams')}
    const env=await f.prepare()
    assert.equal(env.delegate,false)
    assert.equal(env.board,false)
    assert.equal(f.state.enabled,false)
    assert.match(env.notice!,/独立采编/)
  }
})
