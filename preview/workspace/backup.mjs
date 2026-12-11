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
    check(Array.isArray(w.tabs)&&w.tabs.length<=10000,'invalid tabs'); const tabs=new Set(), attached=new Set(), byTab=new Map(), leafIds=new Set(), folderIds=new Set();const visit=n=>{if(n.url)leafIds.add(n.id);else if(n.children){folderIds.add(n.id);n.children.forEach(visit)}};visit(w.root)
    for(const t of w.tabs) {
      check(object(t)&&Number.isSafeInteger(t.id)&&!tabs.has(t.id)&&text(t.title??'')&&(t.url===''||url(t.url))&&ids.has(t.cookieStoreId??w.containerId),'invalid tab')
      tabs.add(t.id);byTab.set(t.id,t);check(t.bookmarkId==null||(leafIds.has(t.bookmarkId)&&!attached.has(t.bookmarkId)),'invalid or duplicate bookmark attachment');if(t.bookmarkId!=null)attached.add(t.bookmarkId)
    }
    // Detect cycles in linear time, and reject dangling parents before writes.
    const done=new Set();for(const t of w.tabs){let x=t;const path=new Set();while(x&&!done.has(x.id)){check(!path.has(x.id),'cyclic tab tree');path.add(x.id);check(x.parentId==null||tabs.has(x.parentId),'missing tab parent');x=byTab.get(x.parentId)}for(const id of path)done.add(id)}
    check(w.folderColors===undefined||object(w.folderColors)&&Object.entries(w.folderColors).every(([id,color])=>folderIds.has(id)&&/^#[0-9a-f]{6}$/i.test(color)),'invalid folder color')
    check(w.bookmarkPageTitles===undefined||object(w.bookmarkPageTitles)&&Object.entries(w.bookmarkPageTitles).every(([id,title])=>leafIds.has(id)&&text(title)&&title.trim()),'invalid page-following bookmark titles')
    check(w.expanded===undefined||Array.isArray(w.expanded)&&w.expanded.every(x=>folderIds.has(x)),'invalid expanded folder')
  }
  check(b.routes===undefined||Array.isArray(b.routes)&&b.routes.length<=10000&&b.routes.every(r=>object(r)&&text(r.domain,253)&&/^[a-z0-9.-]+$/i.test(r.domain)&&wsIds.has(r.workspaceId)&&ids.has(r.containerId)),'invalid routing rules')
  if(b.trash) {tree(b.trash,new Set());check(Array.isArray(b.trash.children),'invalid trash root')}
  return b
}

// Deterministic content checksum; not a signature or encryption. Legacy v1
// backups (including the offline Zen converter) are still accepted.
const canonical = x => Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x)
async function checksum(data) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(data)))
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')
}
export async function sealBackup(data) {
  const payload=JSON.parse(JSON.stringify(data));delete payload.integrity
  const text=JSON.stringify({...payload,integrity:{algorithm:'SHA-256',digest:await checksum(payload)}},null,2)
  await verifyBackup(text);return text
}
export async function verifyBackup(text) {
  const data=validateBackup(text)
  if(data.integrity!==undefined) {
    const {integrity,...payload}=data
    check(object(integrity)&&integrity.algorithm==='SHA-256'&&/^[a-f0-9]{64}$/.test(integrity.digest),'invalid checksum')
    check(await checksum(payload)===integrity.digest,'checksum mismatch (file changed or damaged)')
  }
  return data
}
// Firefox Places stores serialized URLs, not necessarily the original string.
// Compare URL serialization only here: do not weaken live-tab matching or
// discard query strings, fragments, path case, or meaningful trailing slashes.
function sameImportedUrl(expected, actual) {
  if(expected===actual)return true
  if(typeof expected!=='string'||typeof actual!=='string')return false
  try { return new URL(expected).href===new URL(actual).href } catch { return false }
}
// Verify the native bookmark store after import, ignoring newly allocated IDs
// but checking every mapped ID, item type, destination, title and sibling order.
// Report a source location without exposing private URLs or titles in the journal.
export function verifyImportedTree(expected, actual, map, root=true, location='root') {
  const at=message=>`${message} (${location})`
  check(actual&&map.get(expected.id)===actual.id,at('imported bookmark ID mismatch'))
  check(root||expected.title===(actual.title??''),at('imported title mismatch'))
  const expectedType=expected.type==='separator'?'separator':expected.url!==undefined?'bookmark':'folder'
  const actualType=actual.type??(actual.url!==undefined?'bookmark':'folder')
  check(expectedType===actualType&&sameImportedUrl(expected.url,actual.url),at('imported bookmark type or URL mismatch'))
  const children=expected.children??[], stored=actual.children??[]
  check(children.length===stored.length,at('imported child count mismatch'))
  for(let i=0;i<children.length;i++)verifyImportedTree(children[i],stored[i],map,false,`${location}/${i+1}`)
}
