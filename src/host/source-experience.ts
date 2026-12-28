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

export const lesson=z.strictObject({
  action:z.enum(['create','confirm','revise']),
  observations:z.array(z.string().min(1).max(48)).min(1).max(8)
    .describe('Refs from review in this attempt. Include every observation needed for this comparison.'),
  sourceId:z.string().min(1).max(128).optional().describe('For a reviewed channel insight only.'),
  id:z.string().min(1).max(128).optional().describe('Existing lesson ID for confirm or revise.'),
  revision:z.number().int().positive().optional().describe('Current lesson revision from review.'),
  technique:technique.optional().describe('General technique for create or revise.'),
  insight:researchText(260).optional().describe('Channel-specific observation for create or revise.'),
  reason:researchText(240).optional().describe('Required for revise. State what changed.'),
  retainEvidence:z.boolean().optional().describe('For revise only, if earlier observations still support the revised wording.'),
})
export type Lesson=z.infer<typeof lesson>
