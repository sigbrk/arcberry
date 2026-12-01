// Portable, versioned backup format. Native Firefox IDs are references within
// the file only; import remaps all of them. No cookies or credentials are read.
export const BACKUP_FORMAT = 'arcbery-workspaces'
export const MAX_BACKUP_BYTES = 32 * 1024 * 1024
const text = (x, max=16384) => typeof x === 'string' && x.length <= max
const object = x => x && typeof x === 'object' && !Array.isArray(x)
const url = x => text(x) && /^[a-z][a-z0-9+.-]*:/i.test(x) && !/[\u0000-\u001f\u007f]/.test(x)
const check = (ok, message) => { if(!ok) throw Error(`Invalid Arcbery backup: ${message}`) }
export function portableTree(node) {
  return {id:node.id,title:node.title??'',...(node.type==='separator'?{type:'separator'}:node.url?{url:node.url}:{children:(node.children??[]).map(portableTree)})}
}
export function validateBackup(input) {
  check(typeof input==='string' && input.length<=MAX_BACKUP_BYTES && new TextEncoder().encode(input).length<=MAX_BACKUP_BYTES,'file exceeds 32 MB or is not text')
  let b; try { b=JSON.parse(input) } catch { throw Error('Invalid Arcbery backup: not JSON') }
  check(object(b)&&b.format===BACKUP_FORMAT&&b.version===1,'unsupported format or version')
  check(Array.isArray(b.workspaces)&&b.workspaces.length<=1000&&Array.isArray(b.identities)&&b.identities.length<=1000,'invalid workspace or identity list')
  const ids=new Set(['firefox-default']), wsIds=new Set();let count=0
  for(const i of b.identities) {
    check(object(i)&&text(i.id,128)&&!ids.has(i.id)&&text(i.name,256)&&i.name.trim(),'invalid or duplicate identity')
    ids.add(i.id)
  }
  function tree(n, seen, depth=0) {
    check(++count<=100000&&depth<=100&&object(n)&&text(n.id,128)&&!seen.has(n.id)&&text(n.title),'invalid, duplicate or excessively deep bookmark')
    seen.add(n.id)
    if(n.type==='separator'){check(n.url===undefined&&n.children===undefined,'invalid separator');return}
    if(n.url!==undefined){check(url(n.url)&&n.children===undefined,'invalid bookmark URL');return}
    check(Array.isArray(n.children),'invalid folder');for(const child of n.children)tree(child,seen,depth+1)
  }
  for(const w of b.workspaces) {
    check(object(w)&&text(w.id,128)&&!wsIds.has(w.id)&&text(w.name,256)&&w.name.trim()&&ids.has(w.containerId),'invalid workspace')
    wsIds.add(w.id);const seen=new Set();tree(w.root,seen);check(Array.isArray(w.root.children),'workspace root must be a folder')
    check(Array.isArray(w.tabs)&&w.tabs.length<=10000,'invalid tabs'); const tabs=new Set()
    for(const t of w.tabs) {
      check(object(t)&&Number.isSafeInteger(t.id)&&!tabs.has(t.id)&&text(t.title??'')&&(t.url===''||url(t.url))&&ids.has(t.cookieStoreId??w.containerId),'invalid tab')
      tabs.add(t.id);check(t.bookmarkId==null||seen.has(t.bookmarkId),'invalid bookmark attachment')
    }
    check(w.expanded===undefined||Array.isArray(w.expanded)&&w.expanded.every(x=>seen.has(x)),'invalid expanded folder')
  }
  check(b.routes===undefined||Array.isArray(b.routes)&&b.routes.length<=10000&&b.routes.every(r=>object(r)&&text(r.domain,253)&&/^[a-z0-9.-]+$/i.test(r.domain)&&wsIds.has(r.workspaceId)&&ids.has(r.containerId)),'invalid routing rules')
  if(b.trash) {tree(b.trash,new Set());check(Array.isArray(b.trash.children),'invalid trash root')}
  return b
}
