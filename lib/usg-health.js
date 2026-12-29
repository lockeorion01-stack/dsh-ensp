// Parse only the documented fields present in the USG console evidence. Do not
// combine management, device and dynamic memory into a single utilization.
export function parseUsgResources(sample){
 const {cpu,memory,sessions}=sample??{}
 const lines=value=>typeof value==='string'?value.split(/\r?\n/u).map(line=>line.trim()):[]
 function unique(rows, pattern) {
  const found=rows.filter(line=>pattern.test(line))
  return found.length===1 ? found[0] : ''
 }
 function percentage(text) {
  const match=/^(\d+(?:\.\d+)?)%(?:\s|$)/u.exec(text??'')
  return match && Number(match[1])<=100 ? Number(match[1]) : null
 }
 const cpuRow=unique(lines(cpu), /^CPU Usage\s*:/u)
 const current=percentage(cpuRow.split(/^CPU Usage\s*:\s*/u)[1])
 const maximum=percentage(cpuRow.split(/\s+Max:\s*/u)[1])
 const rows=lines(memory)
 function plane(name) {
  const headers=rows.filter(line=>line.startsWith(name+' Total Memory Is:'))
  if(headers.length!==1)return null
  const section=[]
  for(let i=rows.indexOf(headers[0])+1;i<rows.length;i++){
   if(/^(?:\S+ Total Memory Is:|Dynamic Memory Using Percentage Is:)/u.test(rows[i]))break
   section.push(rows[i])
  }
  return percentage(unique(section, /^Memory Using Percentage Is:/u).split(/:\s*/u)[1])
 }
 const management=plane('System'),device=plane('Device')
 const dynamic=percentage(unique(rows, /^Dynamic Memory Using Percentage Is:/u).split(/:\s*/u)[1])
 const match=/^Current Total Sessions\s*:\s*(\d+)$/u.exec(unique(lines(sessions), /^Current Total Sessions\s*:/u))
 const total=match&&Number.isSafeInteger(Number(match[1]))?Number(match[1]):null
 return {complete:[current,management,device,dynamic,total].every(v=>v!==null),cpu_percent:current,cpu_historical_max_percent:maximum,
  management_memory_percent:management,device_memory_percent:device,dynamic_memory_percent:dynamic,sessions:total}
}

export function evaluateUsgHealth({samples,limits}){
 if(!Array.isArray(samples)||!samples.length||!limits||!Number.isSafeInteger(limits.min_samples)||limits.min_samples<1
  ||!['cpu_percent','management_memory_percent','device_memory_percent','dynamic_memory_percent'].every(k=>Number.isFinite(limits[k])&&limits[k]>0&&limits[k]<=100))throw Error('USG health requires samples and explicit resource limits/min_samples')
 const parsed=samples.map(parseUsgResources),violations=[]
 parsed.forEach((s,index)=>{for(const key of ['cpu_percent','management_memory_percent','device_memory_percent','dynamic_memory_percent'])if(s[key]!==null&&s[key]>limits[key])violations.push({sample:index+1,metric:key,value:s[key],limit:limits[key]})})
 const status=violations.length?'FAIL':parsed.length<limits.min_samples||parsed.some(s=>!s.complete)?'INCONCLUSIVE':'PASS'
 return {ok:status==='PASS',status,scope:'Observed resource health only; no throughput, concurrency or maximum capacity claim.',performance_accepted:false,limits,samples:parsed,violations}
}
