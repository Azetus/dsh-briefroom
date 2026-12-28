import type { Context } from '@deepseek-ai/cordis'
import { registerDataHttp } from './http.ts'
import { type LibraryService,memoryActionSchema } from './library.ts'
import type { Newsroom } from './newsroom.ts'
import { registerUserTool } from './user-tool.ts'

export function registerMemory(ctx:Context,library:LibraryService,room:Newsroom){
  ctx.inject(['webServer'],scope=>registerDataHttp(scope,'library',()=>library.snapshot(),input=>library.action(input)))
  registerUserTool(ctx,room,{
    name:'briefroom_memory',schema:memoryActionSchema,
    description:'查看或修改简报室的个性化记忆。先 get 查询状态和依据。明确要求后用 update 设置 enabled 或 followSaved，exclude 减少推荐、restore 撤销排除、correct 修正兴趣、forget 忘记单项、clear 清空推断。写操作必须带最新 version 和本轮用户原文 quote。显式追踪用 briefroom_follow，编辑要求用 briefroom_settings。',
    confirm:args=>args.action==='clear' || args.enabled===true || args.followSaved===true,
    review:({quote:_,...args})=>({kind:'ask',reason:'确认修改简报室个性化记忆？ '+JSON.stringify(args)}),
    apply:(args,signal,verify)=>library.memory(args,signal,verify),
  })
}
