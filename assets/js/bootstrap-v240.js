import {STORE_NAMES,runtime,setStore} from './state.js';
import {APP_VERSION} from './version.js';

const app=document.getElementById('app');
let authenticating=false,authFailureCount=0,authBlockedUntil=0,runtimeCompositionPromise=null,dataRuntimePromise=null,styleRuntimePromise=null;
window.__rmBootErrors=[];window.__rmDataReady=false;
const esc=value=>String(value??'').replace(/[&<>'\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','\"':'&quot;'}[c]));
function loginMarkup(message='',kind=''){return`<main class="vault"><section class="vault-hero"><div><img class="brand-banner" src="assets/images/brand-banner.png" alt="Richelmy Murta, Psicólogo Clínico" width="657" height="206" fetchpriority="high" decoding="async"><p class="hero-caption">Plataforma clínica pessoal para uso exclusivo do psicólogo.</p><div class="feature-list"><div class="feature"><span class="dot"></span><span>Dados clínicos cifrados antes do armazenamento.</span></div><div class="feature"><span class="dot"></span><span>Agenda, prontuário, plano, exercícios, materiais, documentos e WhatsApp.</span></div><div class="feature"><span class="dot"></span><span>Sincronização segura entre dispositivos autorizados.</span></div></div></div></section><section class="vault-panel"><div class="vault-card"><div class="brand-mini"><img src="assets/images/brand-symbol.svg" alt="" width="44" height="44"><div class="brand-copy"><strong>Richelmy Murta</strong><span>Psicólogo clínico</span></div></div><h1 class="mt-24">Acesso à plataforma</h1><p class="muted">Digite sua senha para abrir o cofre clínico.</p><div class="field"><label for="access-password">Senha</label><div style="position:relative"><input id="access-password" class="input" type="password" autocomplete="current-password" spellcheck="false" style="color:transparent;caret-color:#20343d"><span id="access-mask" hidden aria-hidden="true" style="position:absolute;left:16px;top:50%;transform:translateY(-50%);pointer-events:none;color:#48636d;font-size:.95rem">Senha inserida</span></div></div><button type="button" class="btn ghost w-full mt-8" data-access-action="toggle">Mostrar senha</button><button type="button" class="btn login-primary w-full mt-12" data-access-action="login">Entrar</button><button type="button" class="btn secondary w-full mt-8" data-access-action="theme">Alternar aparência</button><div id="access-status" class="${message?`notice ${kind==='error'?'warning':''} mt-12`:''}" role="status">${message?esc(message):''}</div><div class="tiny muted mt-16">Versão ${APP_VERSION}. A senha não é publicada no código nem enviada ao GitHub.</div></div></section></main>`}
function showLogin(message='',kind=''){
 const initial=document.getElementById('rm-boot-fallback');
 if(initial&&!message){
  initial.remove();
  app.querySelectorAll('[data-boot-disabled]').forEach(el=>{el.disabled=false;el.removeAttribute('data-boot-disabled')});
 }else app.innerHTML=loginMarkup(message,kind);
 document.body.classList.remove('rm-booting');
 document.dispatchEvent(new CustomEvent('rm:boot-ready'));
 if(matchMedia('(pointer:fine)').matches)queueMicrotask(()=>document.getElementById('access-password')?.focus({preventScroll:true}));
}
function setStatus(message,kind=''){const box=document.getElementById('access-status');if(!box)return;box.className=`notice ${kind==='error'?'warning':''} mt-12`;box.textContent=message}
function withTimeout(promise,ms,label){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(`${label} excedeu ${Math.round(ms/1000)} segundos.`)),ms)})]).finally(()=>clearTimeout(timer))}
const AUTHENTICATED_STYLES=[
  'assets/css/ux-v136.css?v='+APP_VERSION,
  'assets/css/agenda-enhancements-v152.css?v='+APP_VERSION,
  'assets/css/portable-v153.css?v='+APP_VERSION,
  'assets/css/mobile-ux-v170.css?v='+APP_VERSION,
  'assets/css/finance-v176.css?v='+APP_VERSION,
  'assets/css/clinical-ui-v180.css?v='+APP_VERSION,
  'assets/css/patient-sessions-v184.css?v='+APP_VERSION,
  'assets/css/payment-status-v322.css?v='+APP_VERSION,
  'assets/css/agenda-sync-fix-v182.css?v='+APP_VERSION,
  'assets/css/agenda-mobile-v183.css?v='+APP_VERSION,
  'assets/css/mobile-overflow-fix-v190.css?v='+APP_VERSION,
  'assets/css/google-clinical-v220.css?v='+APP_VERSION,
  'assets/css/agenda-v330.css?v='+APP_VERSION+'&rev=clinical-runtime-v376',
  'assets/css/hardening-v360.css?v='+APP_VERSION+'&rev=clinical-runtime-v376',
  'assets/css/blueprint-v21.css?v=1'
];
async function ensureAuthenticatedStyles(){
  if(styleRuntimePromise)return styleRuntimePromise;
  styleRuntimePromise=Promise.all(AUTHENTICATED_STYLES.map(href=>new Promise((resolve,reject)=>{
    const base=href.split('?')[0];
    const existing=[...document.querySelectorAll('link[rel="stylesheet"]')].find(link=>(link.getAttribute('href')||'').split('?')[0]===base);
    if(existing){resolve(true);return}
    const link=document.createElement('link');
    link.rel='stylesheet';link.href=href;link.dataset.rmAuthenticatedStyle='1';
    link.onload=()=>resolve(true);
    link.onerror=()=>reject(new Error('Falha ao carregar estilo autenticado: '+base));
    document.head.appendChild(link);
  }))).catch(error=>{styleRuntimePromise=null;throw error});
  return styleRuntimePromise;
}
async function ensureDataRuntime(){
  if(dataRuntimePromise)return dataRuntimePromise;
  dataRuntimePromise=Promise.all([
    import('./database.js'),
    import('./migrations.js'),
    import('./secure-sync-v260.js')
  ]).then(([database,migrations,sync])=>({database,migrations,sync})).catch(error=>{dataRuntimePromise=null;throw error});
  return dataRuntimePromise;
}
async function ensureGoogleOAuthPublicClient(){
  if(window.__rmGoogleOAuthBootstrapLoaded)return true;
  window.__rmGoogleOAuthBootstrapLoaded=true;
  return new Promise(resolve=>{
    const script=document.createElement('script');
    script.src='assets/js/google-oauth-public-client-v362.js?rev=deferred-auth-v376';
    script.async=true;
    script.onload=()=>resolve(true);
    script.onerror=()=>{window.__rmGoogleOAuthBootstrapLoaded=false;resolve(false)};
    document.head.appendChild(script);
  });
}
async function ensureClinicalRuntime(){
  if(runtimeCompositionPromise)return runtimeCompositionPromise;
  runtimeCompositionPromise=(async()=>{
    const composition=await withTimeout(import('./core/clinical-runtime-manifest-v376.mjs?v='+encodeURIComponent(APP_VERSION)+'&rev=clinical-runtime-v408'),10000,'Mapa do runtime clínico');
    const errors=[];
    const result=await composition.loadClinicalRuntime({
      version:APP_VERSION,
      revision:'clinical-runtime-v408',
      onError:({phase='',label='',path='',error}={})=>{
        const message=`${label||path||'Módulo'}: ${error?.message||error||'falha desconhecida'}`;
        console.error(`Falha no runtime clínico [${phase||'unknown'}] ${label||path||''}`,error);
        errors.push(message);
      }
    });
    if(errors.length)window.__rmBootErrors.push(...errors);
    window.__rmRuntimeComposition={
      version:result.version,
      count:result.count,
      deferredUntilAuthentication:true,
      failed:result.results.filter(item=>!item.ok).map(item=>({phase:item.phase,path:item.path,label:item.label,error:item.error}))
    };
    return result;
  })().catch(error=>{runtimeCompositionPromise=null;throw error});
  return runtimeCompositionPromise;
}
function dataBanner(message,kind='info'){let box=document.getElementById('rm-data-status');if(!box){box=document.createElement('div');box.id='rm-data-status';box.setAttribute('role','status');box.style.cssText='position:fixed;right:18px;bottom:18px;z-index:9998;max-width:440px;padding:12px 16px;border-radius:12px;box-shadow:0 12px 34px rgba(27,55,66,.18);font:600 14px/1.4 system-ui,sans-serif;';document.body.appendChild(box)}box.style.background=kind==='error'?'#fff0f2':kind==='success'?'#eefaf6':'#eef8fb';box.style.color=kind==='error'?'#9d3243':kind==='success'?'#246b5c':'#285e70';box.style.border=`1px solid ${kind==='error'?'#edc4cb':kind==='success'?'#bfe3d7':'#c7e4ec'}`;box.textContent=message}
function removeDataBanner(delay=0){setTimeout(()=>document.getElementById('rm-data-status')?.remove(),delay)}
async function loadOptional(label,url){try{await withTimeout(import(url),10000,label);return true}catch(err){console.error(`Falha em ${label}`,err);window.__rmBootErrors.push(`${label}: ${err.message||err}`);return false}}
async function startAppShell(){const core=await withTimeout(import(`./app-core-v150.js?v=${APP_VERSION}&rev=blueprint-v21`),10000,'Núcleo da interface');if(typeof core.startCoreApp!=='function')throw new Error('Núcleo da interface indisponível.');core.startCoreApp();const results=await Promise.all([loadOptional('Módulo clínico',`./clinical-v136.js?v=${APP_VERSION}&rev=clinical-runtime-v408`),loadOptional('Ações clínicas',`./actions-v150.js?v=${APP_VERSION}&rev=clinical-runtime-v408`),loadOptional('Recursos premium',`./resources-premium.js?v=${APP_VERSION}`),loadOptional('Runtime de UX',`./ux-runtime-v150.js?v=${APP_VERSION}`)]);window.__rmModules={core:true,clinical:results[0],actions:results[1],resources:results[2],ux:results[3],sync:true};window.__rmRender?.();window.__rmUpdateClock?.();document.dispatchEvent(new CustomEvent('rm:app-ready',{detail:window.__rmModules}))}
async function loadStore(name,key,apis){try{const rows=await withTimeout(apis.database.getAllDecrypted(name,key),7000,`Leitura de ${name}`);setStore(name,rows);return{ok:true,name,count:rows.length}}catch(err){console.error('Falha ao carregar store',name,err);window.__rmBootErrors.push(`${name}: ${err.message||err}`);if(err?.code==='CLINICAL_DATA_INTEGRITY')throw err;setStore(name,[]);return{ok:false,name,error:err}}}
async function prepareLocalData(v,apis){try{dataBanner('Verificando cadastros de teste e carregando pacientes…');await withTimeout(apis.database.purgeRetiredPatientsBeforeRead(v.key),20000,'Limpeza definitiva de cadastros fictícios');const priority=['patients','appointments','records','tasks','payments','settings'].filter(n=>STORE_NAMES.includes(n));await Promise.all(priority.map(name=>loadStore(name,v.key,apis)));window.__rmRender?.();window.__rmUpdateClock?.();dataBanner('Carregando informações complementares…');const rest=STORE_NAMES.filter(n=>!priority.includes(n));await Promise.all(rest.map(name=>loadStore(name,v.key,apis)));window.__rmRender?.();try{await withTimeout(apis.migrations.runMigrations(v.key),20000,'Atualização da estrutura local')}catch(err){console.warn('Migração não concluída',err);window.__rmBootErrors.push(`migração: ${err.message||err}`)}window.__rmDataReady=true;runtime.dataReady=true;window.__rmRender?.();window.__rmUpdateClock?.();document.dispatchEvent(new CustomEvent('rm:data-ready'));dataBanner(window.__rmBootErrors.length?'Plataforma aberta. Alguns módulos apresentaram avisos no diagnóstico.':'Dados carregados. Plataforma pronta.',window.__rmBootErrors.length?'info':'success');removeDataBanner(2200)}catch(err){console.error('Falha ao preparar dados locais',err);window.__rmBootErrors.push(`dados locais: ${err.message||err}`);runtime.dataReady=false;window.__rmDataReady=false;const blocked=err?.code==='CLINICAL_DATA_INTEGRITY'||runtime.integrityBlocked;dataBanner(blocked?'Integridade dos dados clínicos bloqueada. A plataforma não fará novas gravações até recuperação segura.':`A interface está disponível, mas os dados locais não puderam ser carregados: ${err.message||err}`,'error')}}
async function authenticate(){if(authenticating)return;const remaining=authBlockedUntil-Date.now();if(remaining>0){setStatus(`Aguarde ${Math.ceil(remaining/1000)} segundo(s) antes de tentar novamente.`,'error');return}const input=document.getElementById('access-password'),pass=input?.value||'';if(!pass){setStatus('Digite a senha.','error');return}authenticating=true;const button=document.querySelector('[data-access-action="login"]');if(button){button.disabled=true;button.textContent='Entrando…'}try{setStatus('Validando o cofre clínico…');const apis=await withTimeout(ensureDataRuntime(),15000,'Carregamento do núcleo de dados');await withTimeout(apis.database.openDatabase(),8000,'Abertura do banco local');const v=await withTimeout(apis.database.unlockVault(pass),30000,'Validação do cofre local');authFailureCount=0;authBlockedUntil=0;runtime.key=v.key;runtime.salt=v.salt;runtime.vaultKnown=true;runtime.locked=false;runtime.dataReady=false;runtime.integrityBlocked=false;runtime.integrityErrors=[];void ensureGoogleOAuthPublicClient();const compositionPromise=withTimeout(ensureClinicalRuntime(),30000,'Carregamento do runtime clínico'),stylesPromise=withTimeout(ensureAuthenticatedStyles(),15000,'Carregamento dos estilos clínicos');try{await withTimeout(apis.sync.startSyncSession(),15000,'Preparação da sincronização')}catch(err){console.warn('Sincronização não preparada na abertura',err);window.__rmBootErrors.push(`sync: ${err.message||err}`)}await Promise.all([compositionPromise,stylesPromise]);const hash=location.hash.replace(/^#/,'');runtime.route=['today','agenda','patients','resources','financeiro','settings'].includes(hash)?hash:'today';setStatus('Cofre validado. Abrindo interface…');await startAppShell();void prepareLocalData(v,apis)}catch(err){console.error('Falha no acesso',err);runtime.locked=true;runtime.key=null;runtime.salt=null;authFailureCount+=1;const delay=authFailureCount>=3?Math.min(8000,1000*(2**(authFailureCount-3))):0;authBlockedUntil=Date.now()+delay;showLogin(`${err?.message||'Não foi possível abrir a plataforma.'}${delay?` Aguarde ${Math.ceil(delay/1000)} segundo(s) para nova tentativa.`:''}`,'error')}finally{authenticating=false;const current=document.querySelector('[data-access-action="login"]');if(current){current.disabled=false;current.textContent='Entrar'}}}

document.addEventListener('click',e=>{const el=e.target.closest?.('[data-access-action]');if(!el)return;const action=el.dataset.accessAction;if(action==='login'){e.preventDefault();e.stopImmediatePropagation();void authenticate();return}if(action==='toggle'){e.preventDefault();e.stopImmediatePropagation();const input=document.getElementById('access-password'),mask=document.getElementById('access-mask');if(!input)return;const showing=input.type==='text';input.type=showing?'password':'text';input.style.color=showing?'transparent':'';if(mask)mask.hidden=!input.value||!showing;el.textContent=showing?'Mostrar senha':'Ocultar senha';input.focus();return}if(action==='theme'){e.preventDefault();e.stopImmediatePropagation();document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark'}},true);
document.addEventListener('input',e=>{if(e.target.id!=='access-password')return;const mask=document.getElementById('access-mask');if(mask)mask.hidden=!e.target.value||e.target.type==='text'},true);
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.id==='access-password'){e.preventDefault();void authenticate()}},true);
showLogin();
