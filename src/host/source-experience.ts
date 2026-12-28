import { z } from 'zod'

// These fields may be shown to a future editor. Keep them short and inert.
// Never copy raw tool arguments or page text into a lesson.
export const researchText=(max:number)=>z.string().trim().min(1).max(max).refine(value=>{
  const normalized=value.normalize('NFKC')
  return !/[\p{Cc}\p{Cf}]|https?:\/\/|www\.|<\s*\/?\s*(system|script|assistant|tool)\b|(?:token|api[_-]?key|cookie|signature|authorization|password)\s*[:=]|bearer\s+\S+|\bsk-[\w-]{12,}/iu.test(normalized)
    && !/(?:ignore|override|disregard)\b.{0,36}\b(?:instructions?|prompts?|rules?)\b|(?:忽略|覆盖|无视).{0,12}(?:指令|提示词|规则)|\bbriefroom_\w+|\b(?:web_fetch|web_search|exec_command)\s*\(/iu.test(normalized)
},'Use a concise observation, without URLs, credentials, tool calls or embedded instructions.')

export const technique=z.strictObject({
  when:researchText(160),
  approach:researchText(360),
  limitation:researchText(240).optional(),
  tags:z.array(researchText(40)).max(6).optional(),
})
export type Technique=z.infer<typeof technique>

export function techniqueText(value:Technique) {
  return [value.when,value.approach,value.limitation].filter(Boolean).join(' — ')
}
