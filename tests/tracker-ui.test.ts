import assert from 'node:assert/strict'
import test from 'node:test'
import type { EventCheck } from '../src/events.ts'
import { defaultT, dictionaries } from '../src/client/dictionaries.ts'
import { checkHistory, checkSummary } from '../src/client/tracker-text.ts'

const shared:EventCheck={
  id:'combined',runId:'issue',checkedAt:1,kind:'progress',pending:true,
  conditionIds:['date','price','platform'],conditionLabels:['日期','售价','平台'],
  summary:'日期、价格和平台已公布',sources:['https://example.org/announcement'],
}
const next:EventCheck={
  ...shared,id:'new',replaces:'combined',conditionIds:['date'],conditionLabels:['日期'],
  checkedAt:2,summary:'延期发售',sources:['https://example.org/delay'],
}

test('部分修订仅显示仍适用的范围，保留旧结论和原始来源，改过的条件不算核查修订',()=>{
  const original={...shared,pendingFor:['price']}
  const checks=[next,original]
  const describe=checkHistory(checks,defaultT)
  assert.deepEqual(describe(original),{
    status:'新进展 · 待刊',conditions:'仍适用 · 售价',superseded:'已被新结论替代 · 日期',retired:'条件已更改或停止 · 平台',
  })
  assert.equal(checkSummary(original,true,defaultT),'仍适用 · 售价')
  assert.equal(describe(next).status,'新进展 · 修订结果 · 待刊')
  assert.equal(checkSummary(next,true,defaultT),'日期 · 延期发售')
  assert.equal(original.summary,shared.summary)
  assert.deepEqual(original.sources,['https://example.org/announcement'])
})

test('修订链只标记确有后继核查的条件，旧版无标签记录不拼接 ID 或当前条件',()=>{
  const middle={...next,pendingFor:[],pending:false}
  const latest={...next,id:'latest',replaces:'new'}
  const original={...shared,pendingFor:['platform']}
  const price={...next,id:'price-new',conditionIds:['price'],conditionLabels:['售价']}
  const legacy={...shared,id:'old',conditionLabels:undefined,pending:false,pendingFor:[]}
  const describe=checkHistory([latest,middle,price,original,legacy],defaultT)
  assert.equal(describe(original).superseded,'已被新结论替代 · 日期 · 售价')
  assert.equal(describe(middle).superseded,'已被新结论替代 · 日期')
  assert.equal(describe(middle).conditions,'')
  assert.equal(describe(latest).superseded,'')
  assert.equal(describe(legacy).retired,'条件已更改或停止')
  assert.equal(describe(legacy).superseded,'')
})

test('八语区分核查修订、旧结论替代、有效范围、用户改动与已刊更正',()=>{
  for(const d of Object.values(dictionaries)) {
    const labels=[d['reader.checkRevision'],d['reader.checkSuperseded'],d['reader.checkApplies'],
      d['reader.conditionRetired'],d['reader.check.correction']]
    assert(labels.every(label=>label?.trim()))
    assert.equal(new Set(labels).size,labels.length)
  }
})
