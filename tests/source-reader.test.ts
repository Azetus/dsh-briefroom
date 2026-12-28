import assert from 'node:assert/strict'
import test from 'node:test'
import { dictionaries } from '../src/client/dictionaries.ts'
import { citation } from '../src/host/source-notes.ts'

test('来源弹窗在八种语言下覆盖全部阅读范围和证据角色，保留上游域名及说明',()=>{
  for (const [locale,dict] of Object.entries(dictionaries)) {
    for (const key of ['reading','role'] as const) {
      const labels=citation.shape[key].unwrap().options.map(value=>
        (dict as Record<string,string>)['reader.'+key+'.'+value])
      assert.ok(labels.every(label=>label?.trim()),locale+' '+key)
      assert.equal(new Set(labels).size,labels.length,locale+' '+key)
    }
    assert.ok(dict['reader.supports'].trim(),locale)
    assert.match(dict['reader.upstream'],/\{host\}/,locale)
    assert.ok(dict['reader.upstreamHint'].trim(),locale)
  }
})
