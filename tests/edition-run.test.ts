import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { runEdition } from '../src/host/edition-run.ts'
import { EditionControl, type contextMessage } from '../src/host/edition-control.ts'
import type { SessionProgress } from '../src/host/sessions.ts'
import type { SourceObservation } from '../src/host/source-observations.ts'

type Source={kind:string;rpcId?:string;senderSessionId?:string}
function agent(id:string) {
  const nextTurn:{id:string;source:Source}[]=[]
  const nextStep:ReturnType<typeof contextMessage>[]=[]
  return {
    id, status:'idle', session:{id,seq:0}, whenIdle:async()=>{},
    inject:(message:ReturnType<typeof contextMessage>)=>{nextStep.push(message)},
    inbox:{nextTurn,nextStep,remove(key:string){
      for(const queue of [nextTurn,nextStep]) {
        const index=queue.findIndex(m=>m.id===key)
        if(index>=0) queue.splice(index,1)
      }
    }},
  }
}
type Agent=ReturnType<typeof agent>
const own={kind:'user',rpcId:'request'}
const report={kind:'agent-message',senderSessionId:'writer'}
const settled={kind:'subagent-settled',senderSessionId:'writer'}

function fixture(solo=false,control?:EditionControl) {
  const bus=new EventEmitter()
  const root=agent('editor')
  const registry=new Map([[root.id,root]])
  const messages:SessionProgress[]=[]
  const cancelled:string[]=[]
  const stop=new AbortController()
  const submitted:unknown[]=[]
  const tree={
    rootOf:(a:Agent)=>a.id==='foreign'?a:root,
    waitForTreeWork:async()=>false,
    interrupt:(id:string,auth:{kind:string;agent:Agent})=>{
      assert.equal(auth.kind,'ancestor')
      assert.equal(auth.agent,root)
      cancelled.push(id)
    },
  }
  const host={
    get:(service:string)=>service==='subagents'&&!solo?tree:undefined,
    agents:{get:(id:string)=>registry.get(id)},
    sessionController:{
      prompt:async()=>{},
      cancel:({sessionId}:{sessionId:string})=>cancelled.push(sessionId),
    },
    on(name:string,fn:(...args:unknown[])=>void) {
      bus.on(name,fn)
      return ()=>bus.off(name,fn)
    },
  }
  const emit=(a:Agent,type:string,data:unknown)=>{
    ++a.session.seq
    bus.emit('session/event',a.session,{type,data})
  }
  const begin=(a:Agent,turn=1,source:Source=a===root?own:report)=>{
    a.status='running'
    emit(a,'turn/start',{turn})
    bus.emit('agent/inbox/claimed',{agent:a,message:{source},turn})
    emit(a,'user/message',{source})
  }
  const end=(a:Agent,turn=1,kind='completed')=>{
    emit(a,'turn/end',{turn,reason:{kind}})
    a.status='idle'
  }
  const start=(id='writer',runId='one',parentSessionId=root.id,local=true)=>{
    const child=agent(id)
    registry.set(id,child)
    bus.emit('subagent/start',{id,runId,parentSessionId,local})
    begin(child)
    return child
  }
  const finish=(a:Agent,runId='one',stopReason='completed')=>{
    bus.emit('subagent/end',{id:a.id,runId,stopReason})
  }
  const fetch=(a:Agent,callId='id',turn=1,name='web_fetch')=>emit(a,'tool/call',{step:1,turn,name,callId})
  const result=(a:Agent,url:string,callId='id',statusCode=200,isError=false,turn=1)=>
    emit(a,'tool/result',{step:1,turn,message:{toolCallId:callId,isError},meta:{url,statusCode}})
  const observations:SourceObservation[]=[]
  const run=(scenario:()=>void|Promise<void>,observe=(o:SourceObservation):void=>{observations.push(o)})=>{
    host.sessionController.prompt=async()=>{
      submitted.push(own)
      await scenario()
    }
    return runEdition(host as unknown as Context,root.id,own.rpcId,'采编',p=>messages.push(p),stop.signal,undefined,observe,control)
  }
  const receipts=()=>messages.flatMap(p=>p.fetched?[p.fetched]:[])
  return {root,tree,bus,messages,cancelled,stop,submitted,emit,begin,end,start,finish,fetch,result,run,receipts,observations}
}

function pair(f:ReturnType<typeof fixture>,a:Agent,seq:number,callId='C') {
  const url='https://source.test/story'
  const call=()=>f.bus.emit('session/event',a.session,{
    type:'tool/call',seq,time:100,data:{turn:1,step:1,name:'web_fetch',callId,arguments:JSON.stringify({url})},
  })
  const result=(turn=1,step=1)=>f.bus.emit('session/event',a.session,{
    type:'tool/result',seq:seq+1,time:130,surfaceOp:'append',sourceEventSeqs:[seq],
    data:{turn,step,message:{toolCallId:callId,isError:false,source:{kind:'tool',callId}},meta:{url,statusCode:200}},
  })
  return {call,result,play:()=>{call();result()}}
}

test('采编观察按会话和调用序号防重放，同一网址真实访问两次分别记录，恢复成员不复活旧激活',async()=>{
  const f=fixture()
  await f.run(()=>{
    const root=pair(f,f.root,10)
    root.play() // unclaimed
    f.begin(f.root)
    root.play()
    root.result()
    root.play()
    pair(f,f.root,12).play()
    const child=f.start()
    pair(f,child,10).play()
    const last=pair(f,child,12)
    last.call()
    f.finish(child)
    last.result()
    const replay=f.start('writer','one')
    pair(f,replay,14).play()
    const next=f.start('writer','two')
    pair(f,next,12).play()
    pair(f,next,14).play()
    f.finish(child)
    pair(f,child,16).play()
    f.end(f.root)
    pair(f,next,16).play()
    f.finish(next,'two')
  })
  assert.deepEqual(f.observations.map(o=>[o.attemptId,o.sessionId,o.activationId,o.callSeq]),[
    ['request','editor','request',10],['request','editor','request',12],
    ['request','writer','one',10],['request','writer','two',14],['request','writer','two',16],
  ])
})

test('采编观察拒绝重试前的会话历史、跨轮次或步骤、外部成员和取消后的回执',async()=>{
  const f=fixture()
  f.root.session.seq=50
  await assert.rejects(f.run(()=>{
    f.begin(f.root)
    pair(f,f.root,10).play()
    const p=pair(f,f.root,60)
    p.call()
    p.result(2)
    p.result(1,2)
    for (const a of [f.start('foreign'),f.start('remote','two','editor',false)]) pair(f,a,10).play()
    f.stop.abort()
    p.result()
  }),{name:'AbortError'})
  assert.deepEqual(f.observations,[])
})

test('原会话同名工具的旧回执不能覆盖或消费新尝试的取页',async()=>{
  const f=fixture()
  f.root.session.seq=50
  await f.run(()=>{
    f.begin(f.root)
    const current=pair(f,f.root,60,'same')
    current.call()
    pair(f,f.root,22,'same').result()
    f.bus.emit('session/event',f.root.session,{type:'tool/result',seq:61,sourceEventSeqs:[22],
      data:{turn:1,step:1,message:{toolCallId:'same'},meta:{url:'https://old.test/',statusCode:200}}})
    assert.deepEqual(f.receipts(),[])
    current.result()
    f.end(f.root)
  })
  assert.deepEqual(f.receipts(),['https://source.test/story'])
  assert.equal(f.observations.length,1)
})

test('来源观察失败或缺少采集锚点仍保留原有引用校验和进度',async()=>{
  const f=fixture()
  let calls=0
  await f.run(()=>{
    f.begin(f.root)
    pair(f,f.root,10).play()
    f.fetch(f.root)
    f.result(f.root,'https://legacy.test/')
    f.end(f.root)
  },()=>{calls++; throw new Error('offline')})
  assert.equal(calls,1)
  assert.deepEqual(f.receipts(),['https://source.test/story','https://legacy.test/'])
})

test('只从本期参与者的创建记录计人，启动失败、再次唤醒、无关会话和旧事件不算新建',async()=>{
  const f=fixture()
  await f.run(()=>{
    f.begin(f.root)
    f.finish(f.start('failed'),'one','failed')
    const child=f.start()
    f.emit(f.root,'subagent/catalog',{childId:child.id})
    const sibling=f.start('second')
    f.emit(f.root,'subagent/catalog',{childId:sibling.id})
    f.emit(f.start('foreign'),'subagent/catalog',{childId:'outside'})
    f.bus.emit('session/event',f.root.session,{seq:-1,type:'subagent/catalog',data:{childId:'old'}})
    const nested=f.start('nested','sub',child.id)
    f.emit(child,'subagent/catalog',{childId:nested.id})
    f.finish(nested,'sub')
    f.finish(child)
    f.finish(sibling)
    f.finish(f.start('writer','again'),'again')
    f.end(f.root)
  })
  assert.deepEqual(f.messages.flatMap(p=>p.createdMemberId?[p.createdMemberId]:[]),['writer','second','nested'])
})

test('只有成员完成通知也能唤醒主编交稿，两个会话相同调用号的取页分别归属',async()=>{
  const f=fixture()
  const {root}=f
  let joins=0
  await f.run(()=>{
    f.begin(root)
    const child=f.start()
    f.emit(root,'subagent/catalog',{childId:child.id})
    f.fetch(root)
    f.fetch(child)
    f.result(root,'https://a.test/')
    f.end(root)
    f.tree.waitForTreeWork=async()=>{
      if (++joins>1) return false
      f.result(child,'https://b.test/')
      f.end(child)
      f.finish(child)
      f.begin(root,2,settled)
      f.fetch(root,'publish',2,'briefroom_publish')
      f.end(root,2)
      return true
    }
  })
  assert.equal(joins,2)
  assert.equal(f.submitted.length,1)
  assert.equal(f.messages[0].status,'running')
  assert.ok(f.messages.some(p=>p.tool==='subagent' && p.createdMemberId==='writer'))
  assert.deepEqual(f.receipts(),['https://a.test/','https://b.test/'])
  assert.equal(f.messages.filter(p=>p.tool==='briefroom_publish').length,1)
  assert.deepEqual(f.bus.eventNames(),[])
})

test('成员先发消息后结束，两个通知在同一轮到达，宿主即使未观测到等待也按序号复查',async()=>{
  const f=fixture()
  let joins=0
  await f.run(()=>{
    f.begin(f.root)
    const child=f.start()
    f.end(f.root)
    f.tree.waitForTreeWork=async()=>{
      if (++joins===1) {
        f.begin(f.root,2,report)
        f.fetch(child)
        f.result(child,'https://during.test/')
        f.end(child)
        f.finish(child)
        f.bus.emit('agent/inbox/claimed',{agent:f.root,turn:2,message:{source:settled}})
        f.end(f.root,2)
      }
      return false
    }
  })
  assert.equal(joins,2)
  assert.equal(f.submitted.length,1)
  assert.deepEqual(f.receipts(),['https://during.test/'])
  assert.ok(f.messages.some(p=>p.status==='waiting'))
})

test('证据必须属于当前本地成员的当前激活和成功调用，子级审批跳转到实际会话',async()=>{
  const f=fixture()
  await f.run(()=>{
    f.begin(f.root)
    for (const excluded of [f.start('foreign'), f.start('other','one','unknown'), f.start('remote','one','editor',false)]) {
      f.fetch(excluded)
      f.result(excluded,'https://not-local.test/')
    }
    const first=f.start()
    f.fetch(first)
    f.finish(first)
    const next=f.start('writer','two')
    f.finish(first)
    f.fetch(next)
    f.result(first,'https://late.test/')
    f.result(next,'https://failed.test/','id',200,true)
    f.fetch(next,'not-found')
    f.result(next,'https://404.test/','not-found',404)
    f.fetch(next,'other',1,'web_search')
    f.result(next,'https://search.test/','other')
    const sub=f.start('reviewer','review','writer')
    f.emit(sub,'approval/asked',{id:'ask'})
    assert.equal(f.messages.at(-1)?.approvalSessionId,sub.id)
    f.emit(sub,'approval/decided',{id:'ask'})
    f.fetch(sub)
    assert.equal(f.messages.at(-1)?.status,'searching')
    f.result(sub,'https://evidence.test/')
    f.result(sub,'https://duplicate.test/')
    f.end(sub)
    f.finish(sub,'review')
    f.end(next,1,'aborted')
    f.finish(next,'two','aborted')
    const resumed=f.start('reviewer','later','writer')
    f.fetch(resumed)
    f.result(resumed,'https://resumed.test/')
    f.end(resumed)
    f.finish(resumed,'later')
    f.end(f.root)
  })
  assert.deepEqual(f.receipts(),['https://evidence.test/','https://resumed.test/'])
  assert.deepEqual(f.cancelled,[])
})

test('没有可选的 subagents 服务时主编仍能单人完成，错误和重复请求不会伪造成功',async()=>{
  const f=fixture(true)
  await f.run(()=>{
    f.begin(f.root)
    f.fetch(f.root)
    f.result(f.root,'https://solo.test/')
    f.end(f.root)
  })
  assert.deepEqual(f.receipts(),['https://solo.test/'])
  await assert.rejects(f.run(()=>{}),/未接收/)
  await assert.rejects(f.run(()=>{f.begin(f.root);f.end(f.root,1,'error')}),/未完成/)
  assert.deepEqual(f.bus.eventNames(),[])
})

test('主编会话插话或旧成员唤醒时立即撤销交稿和取页资格，保留新消息',async()=>{
  for (const source of [{kind:'user',rpcId:'native'},{kind:'agent-message',senderSessionId:'old'}]) {
    const f=fixture()
    await assert.rejects(f.run(()=>{
      f.begin(f.root)
      const member=f.start()
      f.fetch(member)
      f.root.inbox.nextTurn.push({id:'native',source})
      f.bus.emit('agent/inbox/inserted',{agent:f.root,message:{source}})
      assert.match(f.messages.at(-1)?.interrupted??'',/其他请求/)
      f.result(member,'https://late.test/')
    }),/其他请求/)
    assert.deepEqual(f.cancelled,['writer'])
    assert.deepEqual(f.receipts(),[])
    assert.equal(f.root.inbox.nextTurn[0].id,'native')
    assert.deepEqual(f.bus.eventNames(),[])
  }
})

test('用户在宿主接收入箱前取消，撤回迟到的采编请求，保留另一条原生消息',async()=>{
  const f=fixture()
  let admit!:()=>void
  const pending=new Promise<void>(resolve=>{admit=resolve})
  const run=f.run(async()=>{
    await pending
    const message={id:'original',source:own}
    f.root.inbox.nextTurn.push({id:'other',source:{kind:'user',rpcId:'other'}},message)
    f.bus.emit('agent/inbox/inserted',{agent:f.root,message})
  })
  f.stop.abort()
  await assert.rejects(run,{name:'AbortError'})
  admit()
  await new Promise<void>(resolve=>setImmediate(resolve))
  assert.deepEqual(f.root.inbox.nextTurn.map(m=>m.id),['other'])
  assert.deepEqual(f.cancelled,[])
  assert.deepEqual(f.bus.eventNames(),[])
})

test('成员等待无响应也能停止，只中断本次仍在运行的成员',async()=>{
  const f=fixture()
  f.tree.waitForTreeWork=()=>{
    queueMicrotask(()=>f.stop.abort())
    return new Promise<boolean>(()=>{})
  }
  await assert.rejects(f.run(()=>{
    f.begin(f.root)
    const ended=f.start('finished')
    f.end(ended)
    f.finish(ended)
    f.start()
    f.start('foreign')
    f.end(f.root)
  }),{name:'AbortError'})
  assert.deepEqual(f.cancelled,['writer'])
  assert.deepEqual(f.bus.eventNames(),[])
})

const minute=60_000

test('已出刊后停止收尾，不取消接管会话的用户或已经重新激活的成员',async()=>{
  const control=new EditionControl('issue','request')
  const f=fixture(false,control)
  await assert.rejects(f.run(()=>{
    f.begin(f.root)
    f.start()
    f.start('still-working')
    control.end('published')
    f.end(f.root)
    f.begin(f.root,2,{kind:'user',rpcId:'reader'})
    f.start('writer','new')
    f.stop.abort()
  }),{name:'AbortError'})
  assert.equal(control.outcome,'published')
  assert.deepEqual(f.cancelled,['still-working'])
})

test('领取前不计时，主编等待成员也只提醒一次，仍可手动停止并清理未读提示',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const control=new EditionControl('issue','request')
  const f=fixture(false,control)
  const other=randomUUID()
  const run=f.run(()=>{
    t.mock.timers.tick(20*minute)
    f.begin(f.root)
    const child=f.start()
    f.fetch(f.root,'wait',1,'wait_agent')
    t.mock.timers.tick(15*minute-1)
    assert.equal(f.root.inbox.nextStep.length,0)
    t.mock.timers.tick(1)
    assert.equal(child.inbox.nextStep.length,0)
    const [hint]=f.root.inbox.nextStep
    assert.equal(hint.source.kind,'briefroom-context')
    assert.match(hint.content[0].text,/15 minutes/)
    t.mock.timers.tick(45*minute)
    assert.deepEqual(f.root.inbox.nextStep,[hint])
    f.root.inbox.nextStep.push({...hint,id:other})
    f.root.whenIdle=()=>new Promise<void>(()=>{})
  })
  assert.deepEqual(f.cancelled,[])
  f.stop.abort()
  await assert.rejects(run,{name:'AbortError'})
  assert.deepEqual(f.cancelled,['editor','writer'])
  assert.deepEqual(f.root.inbox.nextStep.map(m=>m.id),[other])
  assert.deepEqual(f.bus.eventNames(),[])
})

test('审批与原生提问重叠不重复扣时，空闲主编的上下文不唤醒或打断成员',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const f=fixture(false,new EditionControl('issue','request'))
  await f.run(()=>{
    f.begin(f.root)
    const child=f.start()
    t.mock.timers.tick(7*minute)
    f.emit(child,'approval/asked',{id:'A'})
    t.mock.timers.tick(3*minute)
    f.fetch(f.root,'question',1,'ask_user_question')
    t.mock.timers.tick(10*minute)
    f.emit(child,'approval/decided',{id:'A'})
    assert.equal(f.messages.at(-1)?.approvalSessionId,'editor')
    t.mock.timers.tick(20*minute)
    f.result(f.root,'','question')
    f.end(f.root)
    t.mock.timers.tick(8*minute-1)
    assert.equal(f.root.inbox.nextStep.length,0)
    t.mock.timers.tick(1)
    assert.equal(f.root.inbox.nextStep.length,1)
    assert.equal(f.root.status,'idle')
    f.finish(child)
  })
  assert.deepEqual(f.root.inbox.nextStep,[])
  assert.deepEqual(f.cancelled,[])
})

test('排期在主编提问时入队，答复写入结束后才注入一次，不重入 session/event',async()=>{
  for(const published of [true,false]) {
    const control=new EditionControl('issue','request')
    const f=fixture(true,control)
    await f.run(async()=>{
      f.begin(f.root)
      f.fetch(f.root,'question',1,'ask_user_question')
      control.waiting=true
      control.remind!()
      f.result(f.root,'','question')
      assert.equal(f.root.inbox.nextStep.length,0)
      if(published) control.end('published')
      await Promise.resolve()
      assert.equal(f.root.inbox.nextStep.length,published?0:1)
      if(!published) assert.match(f.root.inbox.nextStep[0].content[0].text,/queued/)
      f.end(f.root)
    })
  }
})

test('同一步待领的排期与计时提醒合并，交稿时撤回，失败后只补未送达的内容',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  for(const queueFirst of [true,false]) {
    const control=new EditionControl('issue','request')
    const f=fixture(true,control)
    await f.run(()=>{
      f.begin(f.root)
      const queued=()=>{control.waiting=true;control.remind!()}
      if(queueFirst) queued()
      t.mock.timers.tick(15*minute)
      if(!queueFirst) queued()
      const inbox=f.root.inbox.nextStep
      assert.equal(inbox.length,1)
      assert.match(inbox[0].content[0].text,/15 minutes.*queued/)
      control.writing=true
      control.withdraw!()
      assert.equal(inbox.length,0)
      control.writing=false
      control.remind!()
      assert.match(inbox.shift()!.content[0].text,/15 minutes.*queued/)
      control.remind!()
      t.mock.timers.tick(30*minute)
      assert.equal(inbox.length,0)
      f.end(f.root)
    })
    assert.equal(control.remind,undefined)
  }
})
