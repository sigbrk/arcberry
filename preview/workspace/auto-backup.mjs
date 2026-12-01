// Rotation is limited to Arcbery's randomly namespaced backup directory.
// No unrelated downloads are erased, and the URL is revoked only after completion.
export const dayNumber=now=>Math.floor(now/86400000)
export const weekNumber=now=>Math.floor(dayNumber(now)/7)
export function backupPaths(namespace,now,kind='scheduled',sequence=0) {
  if(!/^[a-f0-9-]{36}$/i.test(namespace))throw Error('Invalid backup directory ID.')
  const prefix=`Arcbery backups/${namespace}/`
  if(kind==='before-change')return {checkpoint:prefix+`before-change-${sequence%7}.json`}
  return {daily:prefix+`daily-${dayNumber(now)%7}.json`,weekly:prefix+`weekly-${weekNumber(now)%4}.json`}
}
export async function writeBackup(api,filename,text,timeoutMs=20000) {
  const url=URL.createObjectURL(new Blob([text],{type:'application/json'}))
  let listener,timer,startTimer
  try {
    const id=await Promise.race([api.downloads.download({url,filename,saveAs:false,conflictAction:'overwrite'}),new Promise((_,reject)=>{startTimer=setTimeout(()=>reject(Error('Backup did not start; check Firefox download settings.')),timeoutMs)})])
    clearTimeout(startTimer)
    // download() resolves when the download starts, not when it is on disk.
    await new Promise((resolve,reject)=>{
      const finish=(state,error)=>{if(state==='complete')resolve();else if(state==='interrupted')reject(Error(error||'Backup download interrupted.'))}
      listener=change=>{if(change.id===id&&change.state?.current)finish(change.state.current,change.error?.current)}
      api.downloads.onChanged.addListener(listener)
      timer=setTimeout(()=>reject(Error('Backup did not finish; check Firefox download settings.')),timeoutMs)
      Promise.resolve(api.downloads.search({id})).then(items=>{const item=items[0];if(item)finish(item.state,item.error)},reject)
    })
  }finally{if(listener)api.downloads.onChanged.removeListener(listener);clearTimeout(timer);clearTimeout(startTimer);URL.revokeObjectURL(url)}
}
