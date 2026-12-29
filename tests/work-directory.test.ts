import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join,relative,resolve } from 'node:path'
import { existsSync, mkdirSync,rmdirSync,symlinkSync,unlinkSync } from 'node:fs'
import { directory,home,workspace } from './workspace-fixture.ts'
import { directoryStatus,verifyLiveDirectory,workDirectory } from '../src/host/work-directory.ts'

test('本机配置支持相对路径、主目录缩写、Windows 大小写和分隔符',async()=>{
  try {
    process.env.DSH_HOME=relative(process.cwd(),home)
    assert.equal(workDirectory(),directory)
    process.env.DSH_HOME='~/desk'
    assert.equal(workDirectory(),resolve(homedir(),'desk','Briefroom'))
  } finally { process.env.DSH_HOME=home }
  assert.equal(await directoryStatus(directory),'ready')
  if (process.platform==='win32') assert.equal(await directoryStatus(directory.toUpperCase().replaceAll('\\','/')),'ready')
  assert.equal(await directoryStatus('Briefroom'),'changed')
  assert.equal(await directoryStatus(home),'changed')
})

test('按真实目录匹配联接，主目录为联接时也能区分缺失与改向',async()=>{
  const alias=join(home,'alias')
  symlinkSync(directory,alias,'junction')
  assert.equal(await directoryStatus(alias),'ready')
  unlinkSync(alias)
  const nested=join(home,'data'),target=join(nested,'Briefroom')
  mkdirSync(target,{recursive:true})
  symlinkSync(nested,alias,'junction')
  try {
    process.env.DSH_HOME=alias
    assert.equal(await directoryStatus(target),'ready')
    rmdirSync(target)
    assert.equal(await directoryStatus(target),'missing')
    assert.equal(await directoryStatus(home),'changed')
    assert(!existsSync(target))
  } finally {
    process.env.DSH_HOME=home
    unlinkSync(alias)
  }
})

test('定时目标必须同时匹配登记与当前本机目录，远端、无服务和只读检查均不修复',async()=>{
  const {workspaceRegistry,location,workingDirectory}=workspace(['a'])
  const ctx={workspaceRegistry,get:()=>workingDirectory}
  const agent={session:{id:'a'}}
  const verify=(repair:boolean)=>verifyLiveDirectory(ctx,agent,'desk',repair)
  rmdirSync(directory)
  try {
    await assert.rejects(verify(false),/目录/)
    await assert.rejects(verifyLiveDirectory({...ctx,get:()=>undefined},agent,'desk',true),/无法确认/)
    location.remote=true
    await assert.rejects(verify(true),/主机/)
    location.remote=false
    location.main=home
    await assert.rejects(verify(true),/目录/)
    location.main=directory
    assert(!existsSync(directory))
    await verify(true)
    await verify(false)
    assert(existsSync(directory))
  } finally { mkdirSync(directory,{recursive:true}) }
})
