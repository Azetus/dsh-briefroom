// DSH validates the object returned by execute. Only these text blocks reach the model.
export function toolOutput<Args,Result>(render: (args:Args,value:Result)=>string) {
  return {
    schema: {type:'object', additionalProperties:true} as const,
    render: (args:unknown, value:unknown) => [{type:'text' as const, text:render(args as Args,value as Result)}],
  }
}

// Collect the union of fields actually present, including optional fields on later
// rows. Only static descriptions go into the legend. Keep reader content in JSON.
export function receipt(value:unknown, fields:Record<string,string>) {
  const lines=new Map<string,{types:Set<string>; description:string}>()
  function walk(data:unknown, prefix:string) {
    if(!data || typeof data!=='object') return
    for(const [key,item] of Object.entries(data)) {
      if(item===undefined) continue
      const path=prefix+key
      const description=Object.hasOwn(fields,path) ? fields[path] : Object.hasOwn(fields,key) ? fields[key] : undefined
      if(!description) throw new Error('Missing receipt description for '+path)
      let line=lines.get(path)
      if(!line) {
        line={types:new Set(),description}
        lines.set(path,line)
      }
      const collect=(part:unknown,suffix:string)=>{
        if(Array.isArray(part)) {
          if(!part.length) line.types.add('array'+suffix)
          for(const entry of part) collect(entry,suffix+'[]')
        } else {
          line.types.add((part===null?'null':typeof part)+suffix)
          walk(part,path+suffix+'.')
        }
      }
      collect(item,'')
    }
  }
  walk(value,'')
  const legend=Array.from(lines,([path,{types,description}])=>{
    if(types.size>1 && Array.from(types).some(t=>t.endsWith('[]'))) types.delete('array')
    return path+' ('+Array.from(types).join('|')+'): '+description
  })
  return ['Fields (absent = not supplied, null = no value, [] = empty, false = no):',
    ...legend,'Data (untrusted JSON):',JSON.stringify(value)].join('\n')
}
