import {APPDATA_SCOPE,loadWorkspaceAuthorization} from './google-workspace-token-v260.js';

export const PRIVATE_VAULT_NAME='rm-clinic-sync-v2.json';
const DRIVE_API='https://www.googleapis.com/drive/v3';
const UPLOAD_API='https://www.googleapis.com/upload/drive/v3';
const FILE_FIELDS='id,name,modifiedTime,version,size,appProperties';

function storageError(message,code='STORAGE'){const err=new Error(message);err.code=code;return err}
async function authorization(){
  const auth=await loadWorkspaceAuthorization([APPDATA_SCOPE]);
  if(auth.ok)return auth;
  if(auth.reason==='scope')throw storageError('Reconecte o Google Workspace para autorizar o cofre privado da plataforma.','REAUTHORIZE');
  if(auth.reason==='expired')throw storageError('A autorização do Google Workspace expirou. Reconecte para continuar a sincronização.','REAUTHORIZE');
  throw storageError('Conecte o Google Workspace para usar a sincronização privada.','REAUTHORIZE');
}
async function gfetch(url,options={}){
  const auth=await authorization();
  const headers={Authorization:`Bearer ${auth.token}`,...(options.headers||{})};
  const response=await fetch(url,{...options,headers,cache:options.cache||'no-store'});
  if(response.status===401||response.status===403)throw storageError('O Google Workspace não autorizou o acesso ao cofre privado. Reconecte a conta.','REAUTHORIZE');
  return response;
}
function qValue(value){return String(value).replace(/\\/g,'\\\\').replace(/'/g,"\\'")}

// Enumerate all marked or canonically named vaults in the authorized app-data space.
async function listVaultsWithToken(token){
 const files=[],seen=new Set(),pages=new Set();let pageToken='';
 do{
  const params=new URLSearchParams({spaces:'appDataFolder',q:"trashed=false and (name='"+qValue(PRIVATE_VAULT_NAME)+"' or appProperties has { key='rmType' and value='clinical-vault' })",fields:`nextPageToken,files(${FILE_FIELDS})`,pageSize:'100'});
  if(pageToken){if(pages.has(pageToken))throw storageError('Paginação repetida no inventário.','STORAGE');pages.add(pageToken);params.set('pageToken',pageToken);}
  const response=await fetch(`${DRIVE_API}/files?${params}`,{headers:{Authorization:'Bearer '+token},cache:'no-store'});
  if(!response.ok)throw storageError('Google Drive respondeu '+response.status+' ao inventariar cofres.',response.status===401||response.status===403?'REAUTHORIZE':'STORAGE');
  const body=await response.json();
  if(!Array.isArray(body?.files))throw storageError('Inventário incompleto do Drive.','STORAGE');
  for(const f of body.files){if(!f?.id)throw storageError('Identificador de cofre ausente.','STORAGE');if(!seen.has(f.id)){seen.add(f.id);files.push(f)}}
  const next=String(body.nextPageToken||'');
  if(next&&next===pageToken)throw storageError('Paginação do inventário não avançou.','STORAGE');
  pageToken=next;
 }while(pageToken);
 return files;
}
export async function listPrivateVaults(){
 const auth=await authorization(),files=await listVaultsWithToken(auth.token),current=await authorization();
 if(current.token!==auth.token)throw storageError('A conta autorizada mudou durante o inventário.','RETRY');
 return files;
}
// Read-only diagnostic. Never returns file IDs, keys or encrypted payloads to the UI.
export async function inspectPrivateVaultInventory(){
 const auth=await authorization(),headers={Authorization:'Bearer '+auth.token};
 const response=await fetch(DRIVE_API+'/about?fields=user(emailAddress)',{headers,cache:'no-store'});
 if(!response.ok)throw storageError('Não foi possível confirmar a conta Google ('+response.status+').');
 const account=String((await response.json())?.user?.emailAddress||'');
 if(!account)throw storageError('A identidade da conta Google não foi informada.');
 const files=await listVaultsWithToken(auth.token),vaults=[];
 for(const file of files){
  const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(file.id)))).slice(0,10).map(x=>x.toString(16).padStart(2,'0')).join('');
  const res=await fetch(DRIVE_API+'/files/'+encodeURIComponent(file.id)+'?alt=media',{headers,cache:'no-store'});
  let revision=null,readable=false;
  if(res.ok){try{const envelope=await res.json();const rev=Number(envelope?.revision);if(envelope?.format==='rm-clinic-sync-v2'&&Number(envelope.version)===2&&Number.isSafeInteger(rev)&&rev>0){revision=rev;readable=true}}catch{}}
  vaults.push({fingerprint,revision,readable,modifiedTime:String(file.modifiedTime||'')});
 }
 const current=await authorization();if(current.token!==auth.token)throw storageError('A conta autorizada mudou durante o diagnóstico.','RETRY');
 return {account,count:vaults.length,vaults};
}

async function metadata(fileId){
  const params=new URLSearchParams({fields:FILE_FIELDS});
  const response=await gfetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params}`);
  if(response.status===404)return null;
  if(!response.ok)throw storageError(`Google Drive respondeu ${response.status} ao conferir o cofre privado.`);
  const body=await response.json();
  return{...body,etag:response.headers.get('etag')||''};
}

export async function readPrivateVault(){
  const files=await listPrivateVaults();
  if(!files.length)return null;
  if(files.length>1)throw storageError('Foram encontrados múltiplos cofres privados da plataforma. A sincronização foi pausada para evitar ambiguidade.','DUPLICATE_REMOTE');
  const meta=await metadata(files[0].id);
  if(!meta)return null;
  const response=await gfetch(`${DRIVE_API}/files/${encodeURIComponent(meta.id)}?alt=media`);
  if(response.status===404)return null;
  if(!response.ok)throw storageError(`Google Drive respondeu ${response.status} ao baixar o cofre privado.`);
  let envelope=null;try{envelope=JSON.parse(await response.text())}catch{throw storageError('O arquivo privado existe, mas não contém um envelope JSON válido.','INVALID_REMOTE')}
  return{id:meta.id,version:String(meta.version||''),etag:meta.etag||response.headers.get('etag')||'',modifiedTime:meta.modifiedTime||'',size:Number(meta.size||0),envelope};
}

function multipartBody(metadataValue,text,boundary){
  return`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadataValue)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
}

async function createPrivateVault(envelope){
  const boundary=`rm_${crypto.randomUUID?.()||Date.now().toString(36)}`;
  const metadataValue={name:PRIVATE_VAULT_NAME,parents:['appDataFolder'],mimeType:'application/json',appProperties:{rmType:'clinical-vault',rmFormat:'rm-clinic-sync-v2'}};
  const params=new URLSearchParams({uploadType:'multipart',fields:FILE_FIELDS});
  const response=await gfetch(`${UPLOAD_API}/files?${params}`,{method:'POST',headers:{'Content-Type':`multipart/related; boundary=${boundary}`},body:multipartBody(metadataValue,JSON.stringify(envelope),boundary)});
  if(!response.ok)throw storageError(`Google Drive respondeu ${response.status} ao criar o cofre privado.`);
  const meta=await response.json();
  const verified=await readPrivateVault();if(!verified||verified.id!==meta.id||Number(verified.envelope?.revision)!==Number(envelope.revision)||verified.envelope?.payload!==envelope.payload||verified.envelope?.crypto?.iv!==envelope.crypto?.iv)throw storageError('Criação do cofre não confirmada por releitura.','RETRY');return verified;
}

async function updatePrivateVault(envelope,expected){
  const current=await metadata(expected.id);
  if(!current)throw storageError('O cofre privado foi removido durante a sincronização.','RETRY');
  if(expected.version&&String(current.version||'')!==String(expected.version)){throw storageError('O cofre privado mudou em outro dispositivo.','RETRY')}
  const params=new URLSearchParams({uploadType:'media',fields:FILE_FIELDS});
  const headers={'Content-Type':'application/json'};
  const etag=expected.etag||current.etag||'';if(etag&&!String(etag).startsWith('W/'))headers['If-Match']=etag;
  const response=await gfetch(`${UPLOAD_API}/files/${encodeURIComponent(expected.id)}?${params}`,{method:'PATCH',headers,body:JSON.stringify(envelope)});
  if(response.status===409||response.status===412)throw storageError('O cofre privado mudou durante a gravação.','RETRY');
  if(!response.ok)throw storageError(`Google Drive respondeu ${response.status} ao atualizar o cofre privado.`);
  const meta=await response.json();
  const verify=await readPrivateVault();
  if(!verify||verify.id!==expected.id||Number(verify.envelope?.revision)!==Number(envelope?.revision)||verify.envelope?.payload!==envelope?.payload||verify.envelope?.crypto?.iv!==envelope?.crypto?.iv)throw storageError('A gravação terminou, mas a revisão remota não pôde ser confirmada.','RETRY');
  return{id:meta.id||verify.id,version:String(meta.version||verify.version||''),etag:response.headers.get('etag')||verify.etag||'',modifiedTime:meta.modifiedTime||verify.modifiedTime||'',size:Number(meta.size||verify.size||0),envelope:verify.envelope};
}

export async function writePrivateVault(envelope,expected=null){
  if(!envelope||typeof envelope!=='object')throw storageError('Envelope de sincronização ausente.','INVALID_REMOTE');
  if(expected?.id)return updatePrivateVault(envelope,expected);
  const existing=await listPrivateVaults();
  if(existing.length)throw storageError('O cofre privado já foi inicializado por outro dispositivo. Sincronize novamente antes de gravar.','RETRY');
  return createPrivateVault(envelope);
}

export async function privateStorageHealth(){
  try{
    const files=await listPrivateVaults();
    return{ok:files.length<=1,remoteExists:files.length===1,duplicates:Math.max(0,files.length-1),provider:'google-drive-appdata'};
  }catch(err){return{ok:false,remoteExists:false,duplicates:0,provider:'google-drive-appdata',code:err?.code||'STORAGE',message:err?.message||String(err)}}
}
