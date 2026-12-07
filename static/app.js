import {movementReading, distanceToFix} from './recovery.mjs';
import {mountAssistance} from './assistance.mjs';
const el = id => document.getElementById(id);
let borrowed = true, interval, deadline, watch, active, tracking, sequence = 0, lastRequest = 0, lastRender;
const seenSignals = new Map();
const encoder = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const decoder = s => Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
const tell = message => {el('status').textContent = message;};
async function api(path, body, headers={}) {
  const options = {cache:'no-store',headers,signal:AbortSignal.timeout(30000)};
  if (body !== undefined) Object.assign(options,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers}});
  let res;
  try { res = await fetch('/api/'+path,options); }
  catch { throw Error('Connexion au site interrompue. Vérifiez votre réseau puis réessayez.'); }
  if (!res.headers.get('Content-Type')?.includes('application/json'))
    throw Error('Rechargez la page pour rouvrir votre session sur ce site.');
  if (!res.ok) {
    if (res.status===401 && !el('desk').hidden) endSession();
    const data = await res.json().catch(()=>({}));
    const error = Error(typeof data.detail==='string'?data.detail:'Opération impossible. Vérifiez les informations.');
    error.status = res.status;
    throw error;
  }
  return res.json();
}
const help=mountAssistance(api);
function stop() {
  if(watch!==undefined) navigator.geolocation.clearWatch(watch);
  clearTimeout(tracking?.retry); tracking=undefined; watch=undefined; active=undefined; el('signal').textContent='';
}
function lock(preserveHelpLink=false) {
  help.close(!preserveHelpLink);
  window.dispatchEvent(new Event("recovery-reset"));
  clearTrial(); clearGpsHelp();
  screen='guide'; family=''; matchedIds=null; inventory=[]; speech?.abort(); speech=null;searchVersion++;
  el('guideForm').reset(); el('guideReply').textContent=''; el('idResult').textContent=''; el('identify').reset();
  clearMap(); closeDetails(); paintScreen();
  closeEditor(); lastRender=undefined; resetAuth(); seenSignals.clear(); sequence++; clearInterval(interval); clearTimeout(deadline); stop();
  el('list').replaceChildren(); el('desk').hidden=true; el('welcome').hidden=false;
  el('logout').hidden=true; el('borrowed').checked=false; el('form').close(); el('add').reset();
}
const provider = document.documentElement.dataset.account;
const hosted = ['chatgpt','cloudflare'].includes(provider);
const signoutPath = provider==='cloudflare'?'/cdn-cgi/access/logout':'/signout-with-chatgpt?return_to=%2F';
const intro = el('authIntro').textContent;
let accountMode, keyAttempt;

function closeKeyDialog() {
  keyAttempt?.controller.abort();
  clearTimeout(keyAttempt?.timer);
  keyAttempt = undefined;
  if (el('keyDialog').open) el('keyDialog').close();
}
function resetAuth() {
  closeKeyDialog();
  accountMode = undefined;
  el('choices').hidden = false;
  el('accountForm').hidden = true;
  el('accountForm').reset();
  el('accountSettings').open = false;
  el('welcomeHero').hidden = false;
  el('authTitle').textContent = 'Bienvenue sur Sécurité';
  el('authIntro').textContent = intro;
  el('authStatus').textContent = '';
  el('siteSignin').hidden = true;
  el('siteAddress').hidden = true;
  el('browserHelp').open = false;
  el('copySite').textContent = 'Copier le lien du site';
}
function chooseAccount(mode) {
  resetAuth();
  tell('');
  accountMode = mode;
  const create = mode === 'create';
  el('choices').hidden = true;
  el('accountForm').hidden = false;
  el('welcomeHero').hidden = true;
  el('localFields').hidden = false;
  el('username').required = el('password').required = true;
  el('password').minLength = create ? 12 : 1;
  el('password').autocomplete = create ? 'new-password' : 'current-password';
  el('confirmLabel').hidden = el('confirmation').disabled = !create;
  el('confirmation').required = create;
  el('password').type = el('confirmation').type = 'password';
  el('showPassword').textContent='Afficher le mot de passe';
  el('showPassword').setAttribute('aria-pressed','false');
  el('passwordHint').hidden = !create;
  el('borrowedMode').hidden = el('legacyLogin').hidden = create;
  el('authTitle').textContent = create ? 'Créer mon compte' : 'Me connecter';
  el('authIntro').textContent = create ? 'Choisissez un nom et un mot de passe pour votre espace.' : 'Retrouvez vos objets avec votre nom de connexion.';
  el('submitAccount').textContent = el('authTitle').textContent;
  el('username').focus();
}
async function submitAccount() {
  if (!accountMode || el('submitAccount').disabled) return;
  const create = accountMode === 'create';
  const fields = {username:el('username').value.trim(),password:el('password').value,borrowed:!create && el('borrowed').checked};
  if (create) {
    fields.confirmation=el('confirmation').value;
    if (fields.confirmation !== fields.password) {
      el('authStatus').textContent='Les deux mots de passe doivent être identiques.';
      el('confirmation').focus(); return;
    }
  }
  el('submitAccount').disabled = el('backAuth').disabled = el('legacyLogin').disabled = true;
  el('authStatus').textContent = 'Ouverture de votre espace…';
  let accepted = false;
  try {
    await api(create ? 'account/register' : 'account/password',fields);
    if (create) {
      chooseAccount('login');
      el('username').value = fields.username;
      el('authStatus').textContent = 'Compte créé. Connectez-vous pour retrouver vos objets.';
      el('password').focus();
      return;
    }
    accepted = true;
    await refresh();
    resetAuth();
    el('guideTitle').focus();
  } catch (error) {
    el('authStatus').textContent = accepted ? 'Votre compte est ouvert. Rechargez la page pour afficher vos objets.' : error.message;
  } finally {
    el('submitAccount').disabled = el('backAuth').disabled = el('legacyLogin').disabled = false;
  }
}
async function prepareKey(kind) {
  closeKeyDialog();
  const attach = kind === 'attach';
  const state = {kind,controller:new AbortController()};
  keyAttempt = state;
  const button = el('confirmKey');
  el('keyTitle').textContent = attach ? 'Ajouter une clé d’accès' : 'Connexion par clé d’accès';
  el('keyIntro').textContent = attach
    ? 'Sur votre iPhone, touchez Enregistrer puis confirmez avec Face ID ou votre code. Votre espace reste accessible si vous fermez cette fenêtre.'
    : 'Confirmez la demande sur l’appareil où votre clé est enregistrée.';
  el('keyMessage').textContent = '';
  button.disabled = true;
  button.textContent = 'Préparation…';
  el('keyDialog').showModal();
  try {
    if (!window.PublicKeyCredential || typeof navigator.credentials?.[attach?'create':'get'] !== 'function')
      throw Error('Ce navigateur ne propose pas les clés d’accès. Ouvrez le site dans Safari pour utiliser cette option.');
    const opts = await api('auth/'+kind+'/start',{});
    if (state !== keyAttempt) return;
    opts.challenge = decoder(opts.challenge);
    if (opts.user) opts.user.id = decoder(opts.user.id);
    state.options = opts;
    button.disabled = false;
    button.textContent = attach ? 'Enregistrer' : 'Confirmer la connexion';
    state.timer = setTimeout(()=>{
      if (state !== keyAttempt) return;
      state.options = null;
      button.textContent = 'Réessayer';
      el('keyMessage').textContent = 'La demande a expiré.';
    }, 90000);
  } catch(error) {
    if (state !== keyAttempt) return;
    el('keyMessage').textContent = error.message;
    button.textContent = 'Réessayer';
    button.disabled = false;
  }
}
async function confirmKey() {
  const state = keyAttempt;
  if (!state) return;
  if (!state.options) return prepareKey(state.kind);
  const attach = state.kind === 'attach';
  const button = el('confirmKey');
  button.disabled = true;
  clearTimeout(state.timer);
  try {
    const opts = {publicKey:state.options,signal:state.controller.signal};
    const c = attach ? await navigator.credentials.create(opts) : await navigator.credentials.get(opts);
    if (state !== keyAttempt) return;
    const response = {clientDataJSON:encoder(c.response.clientDataJSON)};
    for (const field of ['attestationObject','authenticatorData','signature','userHandle'])
      if (c.response[field]) response[field] = encoder(c.response[field]);
    await api('auth/'+state.kind+'/finish', {credential:{id:c.id,rawId:encoder(c.rawId),type:c.type,response,
      clientExtensionResults:c.getClientExtensionResults()}, borrowed:el('borrowed').checked});
    if (state !== keyAttempt) return;
    closeKeyDialog();
    await refresh();
    if (!attach) resetAuth();
    tell(attach ? 'Clé d’accès enregistrée dans votre compte.' : '');
  } catch (error) {
    if (state !== keyAttempt) return;
    el('keyMessage').textContent = error.name === 'NotAllowedError'
      ? (attach ? 'Enregistrement annulé. Vous pouvez ajouter la clé plus tard.' : 'Connexion annulée. Vous pouvez réessayer.')
      : error.message;
    state.options = null;
    button.textContent = 'Réessayer';
    button.disabled = false;
  }
}
async function copySiteAddress() {
  const address = location.origin + '/';
  try {
    await navigator.clipboard.writeText(address);
    el('copySite').textContent = 'Lien copié';
  } catch {
    const field = el('siteAddress');
    field.value = address;
    field.hidden = false;
    field.focus();
    field.select();
  }
}
function node(tag,text,cls){
  const n=document.createElement(tag); n.textContent=text; if(cls)n.className=cls; return n;
}
function button(label,fn) {
  const b=node('button',label);
  b.onclick=async()=>{try {await fn();} catch(error) {tell(error.message);}};
  return b;
}
const temporaryWriters = new Map();
function writers(){
  try { return JSON.parse(localStorage.getItem('securite-writers') || '{}') || {}; }
  catch { return {}; }
}
function writerFor(id){ return temporaryWriters.get(id) || writers()[id]; }
function saveWriter(id,token) {
  const keys=writers();
  if(token){ temporaryWriters.set(id,token); keys[id]=token; }
  else { temporaryWriters.delete(id); delete keys[id]; }
  try { localStorage.setItem('securite-writers',JSON.stringify(keys)); return true; }
  catch { return false; }
}
const mobileSystem = /iPhone|iPod/i.test(navigator.userAgent) ? 'ios'
  : /Android/i.test(navigator.userAgent) ? 'android' : '';
const systemName = os => os==='ios'?'iPhone':os==='android'?'Android':'Téléphone';
function matchesDevice(item) {
  return !!mobileSystem && (!item.platform || item.platform===mobileSystem);
}
function localWriter(item) {
  if (item.kind!=='phone' || !matchesDevice(item) || !writerFor(item.id)) return null;
  // Older versions could assign several phones to the same browser.
  const sources=inventory.filter(i=>i.kind==='phone' && writerFor(i.id));
  return sources.length===1 ? writerFor(item.id) : null;
}
function rememberSource(id,token) {
  if (active && active!==id) stop();
  for (const i of inventory) if(i.kind==='phone' && i.id!==id && writerFor(i.id)) saveWriter(i.id,null);
  return saveWriter(id,token);
}
async function bindSource(item) {
  if (borrowed || !matchesDevice(item)) return;
  if (!confirm('Associer cet appareil à « '+item.name+' » ? Il deviendra la source GPS de cette fiche. Son ancien émetteur sera déconnecté.')) return;
  const token=encoder(crypto.getRandomValues(new Uint8Array(32)));
  const gen=sequence;
  await api('items/'+item.id+'/source',{platform:mobileSystem,writer:token});
  if (gen!==sequence || borrowed) return;
  clearGpsHelp();clearTrial();
  const saved=rememberSource(item.id,token);
  await refresh();
  tell(saved?'Téléphone associé. Touchez « Transmettre ma position » pour démarrer le GPS.':'Association valable dans cet onglet uniquement.');
}
let gpsIssue;
function clearGpsHelp() {
  gpsIssue=null;el('gpsHelp').hidden=true;
}
function permissionGuide() {
  if (mobileSystem==='ios') return 'Dans Safari, ouvrez le menu de la page près de la barre d’adresse, puis Réglages du site web → Position → Autoriser. Si nécessaire, ouvrez Réglages de l’iPhone → Confidentialité et sécurité → Service de localisation → Sites web Safari, puis autorisez pendant l’utilisation.';
  if (mobileSystem==='android') return 'Dans les paramètres du site de votre navigateur, autorisez la localisation. Vérifiez aussi que la localisation est activée pour le navigateur dans les réglages Android.';
  return 'Dans les réglages de ce site et de votre appareil, autorisez votre navigateur à accéder à la position.';
}
function gpsBlocked(item) {
  const inTrial=trial?.id===item.id && !trial.done;
  stop();
  gpsIssue={id:item.id,trial:inTrial};
  if (inTrial) {trial.done=true;clearTimeout(trial.timer);el('trialStatus').textContent='Essai interrompu. Aucun nouveau point ne peut être transmis sans autorisation.';}
  el('gpsReason').textContent='L’accès à la position a été refusé sur cet appareil pour « '+item.name+' ».';
  el('gpsSteps').textContent=permissionGuide();
  el('gpsHelp').hidden=false;el('gpsHelpTitle').focus();
}
el('gpsRetry').onclick=async()=>{
  const issue=gpsIssue, item=inventory.find(i=>i.id===issue?.id);
  if (!item || borrowed || !localWriter(item)) {clearGpsHelp();return;}
  try {
    if (issue.trial) await beginTrial(item);
    else {track(item);await refresh();}
  } catch(error) {tell(error.message);}
};
function positionData(pos){
  return {lat:pos.coords.latitude,lon:pos.coords.longitude,accuracy:Math.max(1,pos.coords.accuracy),measured:pos.timestamp/1000};
}
const gpsOptions = {enableHighAccuracy:true,maximumAge:0,timeout:20000};
async function sendLatest(state) {
  if (tracking!==state || !state.pending || state.sending) return;
  clearTimeout(state.retry);
  const point=state.pending;
  state.sending=true;
  try {
    await api('fix',point,{Authorization:'Bearer '+state.token});
    if (tracking!==state) return;
    if (point===state.pending) state.pending=null;
    state.delay=3000;
    el('signal').textContent='Position transmise. Gardez cette page ouverte pour les mises à jour.';
    refresh().catch(e=>tell(e.message));
  } catch(error) {
    if (tracking!==state) return;
    if ([401,403].includes(error.status)) {
      if (error.status===403) saveWriter(active,null);
      stop(); el('signal').textContent='Transmission arrêtée. Vérifiez l’association sur la fiche du téléphone.';
      refresh().catch(e=>tell(e.message)); return;
    }
    if (error.status===422 && point===state.pending) state.pending=null;
    el('signal').textContent=error.status===422 ? 'Mesure GPS invalide. En attente du prochain signal.'
      : 'Position en attente. Un nouvel envoi sera tenté tant que la page reste ouverte.';
    state.delay=Math.min(30000,state.delay*2);
  } finally {
    state.sending=false;
    if (tracking===state && state.pending)
      state.retry=setTimeout(()=>sendLatest(state),state.pending===point?state.delay:0);
  }
}
window.addEventListener('online',()=>{if(tracking)sendLatest(tracking);});
function track(item){
  const token=localWriter(item);
  if (borrowed || !token) throw Error('Ouvrez cette fiche sur le téléphone à associer.');
  if(!navigator.geolocation) throw Error('GPS indisponible dans ce navigateur. Ouvrez le site directement sur le téléphone.');
  clearGpsHelp();stop();active=item.id;
  const state={token,pending:null,sending:false,delay:3000};
  tracking=state;
  el('signal').textContent='Recherche du signal GPS…';
  const problem=err=>{
    if(tracking!==state)return;
    if(err.code===1) gpsBlocked(item);
    else {
      const message=err.code===3?'Le GPS met du temps à répondre. Gardez la page ouverte et rapprochez-vous d’une fenêtre.':'Signal GPS indisponible. Réessayez dans un espace dégagé.';
      el('signal').textContent=message;
      if (trial?.id===item.id && !trial.done && !trial.first) el('trialStatus').textContent=message;
    }
    refresh().catch(e=>tell(e.message));
  };
  try {
    const handle=navigator.geolocation.watchPosition(pos=>{
      if(tracking!==state)return;
      state.pending=positionData(pos); sendLatest(state);
    },problem,gpsOptions);
    if(tracking===state)watch=handle;else navigator.geolocation.clearWatch(handle);
  } catch(e) {
    if (e.name==='SecurityError' || e.name==='NotAllowedError') problem({code:1});
    else {stop();throw e;}
  }
}
let trial;
function stopTrialGps(state) {
  if (state.startedWatch && tracking === state.startedWatch) stop();
}
function clearTrial() {
  if (trial) {
    clearTimeout(trial.timer);
    stopTrialGps(trial);
  }
  trial = undefined;
  el('trialPanel').hidden = true;
  el('trialStatus').textContent = el('trialDetails').textContent = '';
}
function describeReading(fix) {
  const time = new Date(fix.measured * 1000).toLocaleTimeString('fr-FR');
  return time + ' (± ' + Math.ceil(fix.accuracy) + ' m)';
}
function updateTrial(items) {
  if (!trial) return;
  const item = items.find(object => object.id === trial.id);
  if (!item || borrowed) { clearTrial(); return; }
  if (trial.done) return;
  trial.read(trial, item.fix);
  if (!trial.first) return;
  const details = ['Premier signal à ' + describeReading(trial.first)];
  if (trial.latest) {
    details.push('dernier signal à ' + describeReading(trial.latest),
      'écart entre les points d’environ ' + Math.round(trial.distance) + ' m',
      'précisions cumulées de ' + Math.ceil(trial.uncertainty) + ' m');
  }
  el('trialDetails').textContent = details.join(' · ') + '.';
  if (trial.moved) {
    trial.done = true;
    clearTimeout(trial.timer);
    stopTrialGps(trial);
    el('trialStatus').textContent = 'Déplacement détecté. L’écart entre les deux points dépasse leurs précisions GPS estimées.';
  } else {
    el('trialStatus').textContent = trial.latest
      ? 'Deux signaux reçus. Leurs zones de précision se recouvrent encore. Éloignez-vous du point de départ si vous souhaitez poursuivre.'
      : 'Premier signal reçu. Déplacez l’objet en laissant cette page ouverte et attendez le prochain signal.';
  }
}
async function beginTrial(item) {
  if (borrowed || el('desk').hidden) return;
  clearTrial();clearGpsHelp();
  const state = {id:item.id, started:Date.now()/1000, lastMeasured:item.fix?.measured ?? 0, read:movementReading};
  const writer=localWriter(item);
  trial=state;
  el('trialPanel').hidden = false;
  el('trialTitle').textContent = 'Essai de déplacement · ' + item.name;
  el('trialTitle').focus();
  el('trialStatus').textContent = 'En attente d’un premier signal reçu depuis le début de l’essai. ' +
    (item.kind === 'key' ? 'Allumez la balise et vérifiez sa connexion.' :
     writer ? 'Autorisez la localisation sur ce téléphone et gardez la page ouverte.' :
     'Sur le téléphone associé, ouvrez Sécurité et touchez « Transmettre ma position ».');
  state.timer = setTimeout(() => {
    if (trial !== state || state.done) return;
    state.done = true;
    stopTrialGps(state);
    el('trialStatus').textContent = state.first
      ? 'Essai terminé après cinq minutes. Les signaux reçus ne permettent pas de confirmer le déplacement.'
      : 'Essai terminé après cinq minutes sans nouveau signal. Vérifiez le GPS et la connexion de l’émetteur.';
    refresh().catch(e=>tell(e.message));
  }, 300000);
  if (writer && active!==item.id) {
    try {track(item);state.startedWatch=tracking;}
    catch (error) {state.done=true;clearTimeout(state.timer);el('trialStatus').textContent=error.message;}
  }
  await refresh();
}
el('endTrial').onclick = () => { clearGpsHelp(); clearTrial(); refresh().catch(e=>tell(e.message)); };
let editing;
function closeEditor(){
  editing=undefined; el('writerSecret').value='';
  if (el('keyEdit').open) el('keyEdit').close();
  el('editForm').reset();
  el('placeInfo').textContent=el('editError').textContent='';
}
function editKey(item,action){
  closeEditor();
  editing={id:item.id,action};
  const place=action==='landmark';
  el('editTitle').textContent=place?'Enregistrer le lieu du trousseau':'Associer une balise à ce trousseau';
  el('landmarkFields').hidden=!place; el('pairFields').hidden=place; el('programFields').hidden=true;
  el('saveEdit').textContent='Enregistrer';
  el('pairCode').required=!place;
  el('saveEdit').disabled=el('locateHere').disabled=false;
  el('placeInfo').textContent=place?'Ce repère remplacera le précédent. Ajoutez la position du téléphone seulement si les clés sont avec vous.':'';
  el('keyEdit').showModal();
}
el('programEmitter').onclick=()=>{
  if(editing?.action!=='pair')return;
  editing.action='configure'; editing.writer=encoder(crypto.getRandomValues(new Uint8Array(32)));
  el('writerSecret').value=editing.writer;
  el('pairFields').hidden=true; el('pairCode').required=false; el('programFields').hidden=false;
  el('saveEdit').textContent='J’ai copié le secret · Associer';
};
el('cancelEdit').onclick=closeEditor;
el('keyEdit').addEventListener('cancel',e=>{e.preventDefault();closeEditor();});
el('locateHere').onclick=()=>{
  const state=editing;
  if(!state)return;
  if(!navigator.geolocation){el('placeInfo').textContent='GPS indisponible. Vous pouvez saisir un lieu.';return;}
  el('locateHere').disabled=el('saveEdit').disabled=true; el('placeInfo').textContent='Recherche de votre position…';
  navigator.geolocation.getCurrentPosition(pos=>{
    if(state!==editing)return;
    state.position=positionData(pos);
    el('locateHere').disabled=el('saveEdit').disabled=false;
    el('placeInfo').textContent='Position prête à enregistrer, précision estimée à '+Math.ceil(state.position.accuracy)+' m.';
  },err=>{
    if(state!==editing)return;
    el('locateHere').disabled=el('saveEdit').disabled=false;
    el('placeInfo').textContent=(err.code===1?'Localisation refusée.':'GPS indisponible.')+' Vous pouvez enregistrer un lieu par écrit.';
  },{...gpsOptions,maximumAge:10000});
};
el('editForm').onsubmit=async e=>{
  e.preventDefault();
  const state=editing;
  if(!state || el('saveEdit').disabled)return;
  let body;
  if(state.action==='pair') body={claim:el('pairCode').value.trim()};
  else if(state.action==='configure') body={writer:state.writer};
  else body={note:el('placeNote').value.trim(),position:state.position};
  if(state.action==='landmark' && !body.note && !body.position){el('editError').textContent='Indiquez un lieu ou ajoutez votre position.';return;}
  el('saveEdit').disabled=true;
  try {
    await api('items/'+state.id+'/'+state.action,body);
    if(state!==editing)return;
    closeEditor(); await refresh();
    tell(state.action!=='landmark'?'Balise associée. En attente de son premier signal.':'Lieu du trousseau enregistré.');
  } catch(err){if(state===editing){el('editError').textContent=err.message;el('saveEdit').disabled=false;}}
};
function card(item) {
  const box=node('article',''),row=node('div','','row'),actions=node('div','','actions');
  const manual=item.kind==='key-manual';
  const type=manual?'TROUSSEAU SANS BALISE':item.kind==='key'?'TROUSSEAU AVEC BALISE':'TÉLÉPHONE';
  box.append(node('p',type,'eyebrow'),row);
  row.append(node('h2',item.name));
  const source=localWriter(item);
  if (item.kind==='phone') box.append(node('p',item.platform==='ios'?'iPhone':item.platform==='android'?'Android':'Système non renseigné','meta')); if(item.lost)row.append(node('span','Déclaré perdu','badge'));
  if(item.fix){
    const f=item.fix, date=new Date(f.measured*1000).toLocaleString('fr-FR');
    const landmark=f.source==='manual';
    const old=Date.now()/1000-f.measured>3600;
    const label=landmark?'Lieu enregistré par vous':old?'Dernier signal · plus d’une heure':'Dernier signal';
    const hasCoords=Number.isFinite(f.lat)&&Number.isFinite(f.lon);
    box.append(node('p',label+' · '+date+(hasCoords?' · précision estimée à '+Math.ceil(f.accuracy)+' m':''),'meta'));
    if(landmark && f.note)box.append(node('p',f.note));
    if(landmark && item.kind==='key')box.append(node('p','En attente du premier signal de la balise.','meta'));
    if(hasCoords){
      actions.append(button('Voir le point sur cette page',()=>openMap(item)));
      {
        const result = node('p','','meta'); result.setAttribute('role','status');
        const distance = button('Estimer ma distance au point',()=>{
          if (!navigator.geolocation) {result.textContent='Localisation indisponible sur cet appareil.';return;}
          distance.disabled=true; result.textContent='Recherche de votre position pour cette estimation…';
          navigator.geolocation.getCurrentPosition(async pos=>{
            try {
              result.textContent=distanceToFix(positionData(pos),f);
            } catch { result.textContent='Impossible de calculer la distance.'; }
            finally { distance.disabled=false; }
          },err=>{distance.disabled=false;result.textContent=err.code===1?'Localisation refusée. Vous pouvez consulter le point enregistré.':'Position actuelle indisponible. Réessayez à l’extérieur.';},gpsOptions);
        });
        actions.append(distance); box.append(result);
      }
    }
  }else box.append(node('p',manual?'Aucun lieu enregistré.': 'En attente du premier signal.','meta'));
  if(!borrowed){
    if(item.report) {
      const when=new Date(item.report.at*1000).toLocaleString('fr-FR');
      box.append(node('h3','Signalé par une personne'),node('p',when,'meta'));
      if(item.report.note) box.append(node('p',item.report.note));
      if(item.report.point) actions.append(button('Voir le point signalé',()=>help.showReport(item)));
    }
    if(item.kind!=='phone') actions.append(button('Étiquette de signalement',()=>help.manage(item,'tag')));
    if(Number.isFinite(item.fix?.lat) && Number.isFinite(item.fix?.lon))
      actions.append(button('Partager ce point avec un proche',()=>help.manage(item,'share')));
    if(item.kind==='phone')actions.append(button('Informations du téléphone',()=>editDetails(item)));
    if(manual)actions.append(button('Enregistrer un lieu',()=>editKey(item,'landmark')),button('Associer une balise',()=>editKey(item,'pair')));
    if (item.kind==='phone' && !source) {
      box.append(node('p',matchesDevice(item)?'Pour transmettre depuis cet appareil, associez-le à cette fiche.':'Pour recevoir un nouveau point, ouvrez cette fiche sur le téléphone à retrouver et activez la transmission.','meta'));
      if (matchesDevice(item)) actions.append(button('Associer cet appareil à cette fiche',()=>bindSource(item)));
    }
    if(source) actions.append(button(active===item.id?'Arrêter le GPS':'Transmettre ma position',async()=>{
      const wasActive = active === item.id;
      if (trial && !trial.done) clearTrial();
      if(wasActive)stop();else track(item); await refresh();
    }));
    if (!manual && (!trial || trial.done)) {
      const label = source ? 'Tester avec le GPS de ce téléphone' : 'Tester le déplacement';
      actions.append(button(label, () => beginTrial(item)));
    }
    actions.append(button(item.lost?'Marquer retrouvé':'Déclarer perdu',async()=>{await api('items/'+item.id+'/'+(item.lost?'found':'lost'),{});await refresh();}));
    actions.append(button('Retirer',async()=>{
      if(!confirm('Retirer cet objet, effacer sa position et révoquer son émetteur ?'))return;
      await api('items/'+item.id+'/remove',{}); if(active===item.id)stop();
      saveWriter(item.id,null);await refresh();
    }));
  }
  box.append(actions);return box;
}
function emptyObjects() {
  const box=node('article','');
  const filtered=matchedIds || family;
  box.append(node('h2',filtered ? 'Aucune fiche correspondante' : 'Aucun objet associé dans cette catégorie'));
  box.append(node('p',borrowed ? 'Cet appareil est en lecture seule. Vous pouvez consulter les autres méthodes ci-dessous.' :
    filtered ? 'Vérifiez la recherche ou affichez tous vos téléphones.' : 'Associez un objet en votre possession pour enregistrer son premier signal ou un lieu.'));
  if (!borrowed && !filtered) {
    if (screen !== 'key') box.append(button('Associer ce téléphone',()=>openObjectForm('phone')));
    if (screen !== 'phone') box.append(button('Mémoriser le lieu de mes clés',()=>openObjectForm('key-manual')));
  }
  if (filtered) box.append(button('Afficher tous mes téléphones',()=>openScreen('phone')));
  return box;
}
let screen='guide', family='', matchedIds=null, inventory=[], speech=null, detailsItem=null, mappedItem=null;
function paintScreen() {
  const guide=screen==='guide', tools=screen==='phone' || screen==='key';
  el('guide').hidden=!guide; el('results').hidden=guide;
  el('recovery').hidden=!tools || el('desk').hidden;
  el('phoneHelp').hidden=screen!=='phone'; el('keysHelp').hidden=screen!=='key';
  el('toSearch').setAttribute('aria-pressed',String(screen!=='all'));
  el('toItems').setAttribute('aria-pressed',String(screen==='all'));
  el('systems').hidden=screen!=='phone';
  for (const control of el('systems').querySelectorAll('button'))
    control.setAttribute('aria-pressed',String(control.dataset.family===family));
  el('resultTitle').textContent=screen==='phone'?'Retrouver mon téléphone':screen==='key'?'Retrouver mes clés':'Mes objets';
  el('resultIntro').textContent=screen==='phone'?(family?'Les téléphones dont le système reste à préciser figurent aussi dans cette liste.':'Consultez le dernier signal transmis par un téléphone associé.'):
    screen==='key'?'Consultez un lieu mémorisé ou le dernier signal de votre balise.':'Gérez les objets associés à votre compte.';
}
function renderItems() {
  const items=inventory.filter(item=>{
    if (screen==='key') return item.kind!=='phone';
    if (screen!=='phone') return true;
    return item.kind==='phone' && (!family || !item.platform || item.platform===family) && (!matchedIds || matchedIds.includes(item.id));
  });
  const list=el('list');
  list.replaceChildren(...items.map(card));
  if (!items.length) list.append(emptyObjects());
}
function openScreen(next,os='') {
  clearGpsHelp(); clearTrial();
  speech?.abort(); speech=null;
  screen=next; family=os; matchedIds=null; lastRender=undefined;
  searchVersion++;
  el('idResult').textContent=''; el('identify').reset(); el('idMethod').onchange();
  paintScreen(); renderItems();
  (next==='guide'?el('guideTitle'):el('resultTitle')).focus();
}
let searchVersion=0;
el('choosePhone').onclick=()=>openScreen('phone');
el('chooseKeys').onclick=()=>openScreen('key');
el('toSearch').onclick=el('backGuide').onclick=()=>openScreen('guide');
el('toItems').onclick=()=>openScreen('all');
el('systems').onclick=e=>{const btn=e.target.closest('button');if(btn)openScreen('phone',btn.dataset.family);};
el('guideForm').onsubmit=async e=>{
  e.preventDefault();
  const version=++searchVersion;
  const text=el('description').value.trim();
  try {
    const {classify}=await import('./assistant.mjs');
    if (version!==searchVersion || el('desk').hidden) return;
    const kind=classify(text);
    if (kind) {openScreen(kind);el('resultIntro').textContent=kind==='phone'?'Je comprends, vous cherchez votre téléphone. Voici les signaux de votre compte et les méthodes disponibles.':'Je comprends, vous cherchez vos clés. Voici vos trousseaux et les méthodes disponibles.';}
    else el('guideReply').textContent='Cherchez-vous un téléphone ou des clés ? Touchez l’un des deux choix.';
  } catch {el('guideReply').textContent='Choisissez directement Téléphone ou Clés.';}
};
el('dictate').onclick=()=>{
  const Recognition=window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    el('description').focus();
    el('guideReply').textContent='Utilisez le micro du clavier pour dicter, puis touchez Rechercher.';return;
  }
  speech?.abort();
  const voice=new Recognition(); speech=voice; voice.lang='fr-FR'; voice.interimResults=false;
  voice.onresult=e=>{if(speech!==voice)return;el('description').value=e.results[0][0].transcript;el('guideForm').requestSubmit();};
  voice.onerror=()=>{if(speech===voice)el('guideReply').textContent='Vous pouvez écrire votre demande ou choisir un objet.';};
  voice.onend=()=>{if(speech===voice)speech=null;};
  try {voice.start();el('guideReply').textContent='Je vous écoute…';} catch {el('description').focus();}
};
el('idMethod').onchange=()=>{
  const method=el('idMethod').value, input=el('idValue');
  input.value=''; input.inputMode=method==='imei'?'numeric':method==='tel'?'tel':'email';
  input.placeholder=method==='imei'?'15 chiffres':method==='tel'?'+237…':'nom@exemple.com';
};
el('identify').onsubmit=async e=>{
  e.preventDefault();
  const version=++searchVersion;
  try {
    const {matches}=await api('items/identify',{method:el('idMethod').value,value:el('idValue').value});
    if (version!==searchVersion || el('desk').hidden) return;
    family='';matchedIds=matches;paintScreen();renderItems();
    el('idResult').textContent=matches.length ? 'Fiche trouvée dans vos téléphones.' : 'Aucun téléphone associé ne porte cet identifiant.';
    if(matches.length)el('list').scrollIntoView({block:'start'});
  } catch(error){if(version===searchVersion)el('idResult').textContent=error.message;}
};
el('reloadItems').onclick=async()=>{
  try {await refresh();tell('Derniers signaux vérifiés.');} catch(error){tell(error.message);}
};
function fitDetailsDialog() {
  if (!el('detailsDialog').open || !window.visualViewport) return;
  const style=el('detailsDialog').style, vp=window.visualViewport;
  style.setProperty('--visible-top',vp.offsetTop+'px');
  style.setProperty('--visible-height',vp.height+'px');
}
window.visualViewport?.addEventListener('resize',fitDetailsDialog);
window.visualViewport?.addEventListener('scroll',fitDetailsDialog);
function closeDetails() {
  detailsItem=null;el('phoneDetails').reset();el('detailsError').textContent='';el('detailsDialog').close();
}
function editDetails(item) {
  closeDetails();detailsItem=item.id;el('platform').value=item.platform||'';
  for(const [key,id] of [['imei','detailImei'],['tel','detailTel'],['email','detailEmail']])el(id).value=item.identifiers?.[key]||'';
  el('detailsDialog').showModal();fitDetailsDialog();
}
el('cancelDetails').onclick=closeDetails;
el('detailsDialog').addEventListener('cancel',e=>{e.preventDefault();closeDetails();});
el('phoneDetails').onsubmit=async e=>{
  e.preventDefault();
  const id=detailsItem, submit=el('phoneDetails').querySelector('button.primary');
  if (!id || !el('detailsDialog').open || submit.disabled) return;
  submit.disabled=true;
  try {const result=await api('items/'+id+'/details',{platform:el('platform').value,imei:el('detailImei').value,email:el('detailEmail').value,tel:el('detailTel').value});
    if (result.sourceReset) {saveWriter(id,null);if(active===id)stop();if(trial?.id===id)clearTrial();if(gpsIssue?.id===id)clearGpsHelp();}
    if(id!==detailsItem)return;closeDetails();await refresh();
    tell(result.sourceReset?'Informations enregistrées. Associez la fiche depuis le téléphone correspondant.':'Informations enregistrées.');}
  catch(error){if(id===detailsItem)el('detailsError').textContent=error.message;}finally{submit.disabled=false;}
};
let mapView;
function clearMap() {
  mappedItem=null;mapView=null;el('mapDialog').close();el('mapSurface').replaceChildren();el('mapList').replaceChildren();
  el('mapHistory').open=false;el('mapHistory').hidden=true;el('mapCoords').textContent=el('mapTime').textContent=el('mapDistance').textContent='';
}
const latLon=p=>p.lat.toFixed(5)+','+p.lon.toFixed(5);
function drawMap() {
  const {fix:f}=mappedItem, {mode,key,routeOrigin}=mapView;
  const map=document.createElement('iframe');
  map.title=(mode==='route'?'Itinéraire à pied vers ':'Carte de ')+mappedItem.name;
  map.setAttribute('sandbox','allow-scripts allow-same-origin');
  if (mode==='osm') {
    const radius=Math.max(0.003,Math.min(2,f.accuracy/55000)), dx=radius/Math.max(.1,Math.cos(f.lat*Math.PI/180));
    const bounds=[Math.max(-180,f.lon-dx),Math.max(-85,Math.min(84.99,f.lat-radius)),Math.min(180,f.lon+dx),Math.min(85,Math.max(-84.99,f.lat+radius))];
    map.referrerPolicy='no-referrer';
    map.src='https://www.openstreetmap.org/export/embed.html?'+new URLSearchParams({bbox:bounds.join(','),layer:'mapnik',marker:latLon(f)});
  } else {
    const route=mode==='route';
    const args=route?{origin:latLon(routeOrigin),destination:latLon(f),mode:'walking',units:'metric'}:{q:latLon(f),maptype:'satellite'};
    map.referrerPolicy='strict-origin-when-cross-origin';
    map.src='https://www.google.com/maps/embed/v1/'+(route?'directions':'place')+'?'+new URLSearchParams({key,language:'fr',...args});
  }
  el('mapSurface').replaceChildren(map);
}
function displayFix(item) {
  mappedItem=item;
  const f=item.fix;
  el('mapTime').textContent=(f.source==='manual'?'Lieu enregistré le ':'Dernier signal le ')+new Date(f.measured*1000).toLocaleString('fr-FR')+' · précision estimée à '+Math.ceil(f.accuracy)+' m.';
  el('mapCoords').textContent='Latitude '+f.lat.toFixed(5)+' · longitude '+f.lon.toFixed(5);
  const list=el('mapList');
  list.prepend(node('li',describeReading(f)+' · '+latLon(f)));
  if (list.children.length>12) list.lastElementChild.remove();
  el('mapHistory').hidden=list.children.length<2;
  if(mapView.origin) el('mapDistance').textContent=distanceToFix(mapView.origin,f)+' Point de départ mesuré à '+describeReading(mapView.origin)+'.';
  if(mapView.mode) drawMap();
}
async function openMap(item) {
  clearMap();
  const view={key:null,mode:'',origin:null,request:0};mapView=view;
  el('mapTitle').textContent=item.name;el('nearMap').disabled=false;
  el('googleSatellite').hidden=el('googleWalk').hidden=true;
  el('loadMap').hidden=false;el('mapNotice').textContent='Afficher les rues partage le point de l’objet avec OpenStreetMap. Mesurer la distance utilise votre position dans cette page.';el('mapNotice').hidden=false;
  displayFix(item);el('mapDialog').showModal();
  try {
    const config=await api('maps');
    if(mapView!==view || !config.embedKey)return;
    view.key=config.embedKey;el('googleSatellite').hidden=el('googleWalk').hidden=false;
    el('mapNotice').textContent+=' La vue satellite partage le point de l’objet avec Google. Pour un itinéraire, les deux positions sont partagées avec Google.';
  } catch { /* The stored point and the other map stay available. */ }
}
function measureFromHere(route) {
  const view=mapView;if(!view || (route && !view.key)) return;
  if (!navigator.geolocation) {el('mapDistance').textContent='Localisation indisponible sur ce navigateur.';return;}
  const request=++view.request;
  el('mapDistance').textContent='Recherche de votre point de départ…';
  navigator.geolocation.getCurrentPosition(pos=>{
    if (mapView!==view || view.request!==request) return;
    view.origin=positionData(pos);
    el('mapDistance').textContent=distanceToFix(view.origin,mappedItem.fix)+' Point de départ mesuré à '+describeReading(view.origin)+'.';
    if (route) {view.routeOrigin=view.origin;view.mode='route';drawMap();}
  },error=>{
    if (mapView===view && view.request===request) el('mapDistance').textContent=error.code===1?permissionGuide():'Point de départ indisponible. Réessayez près d’une fenêtre.';
  },gpsOptions);
}
el('closeMap').onclick=clearMap;
el('mapDialog').addEventListener('cancel',e=>{e.preventDefault();clearMap();});
el('nearMap').onclick=()=>measureFromHere(false);
el('googleWalk').onclick=()=>measureFromHere(true);
el('loadMap').onclick=()=>{if(mapView){mapView.request++;mapView.mode='osm';drawMap();}};
el('googleSatellite').onclick=()=>{if(mapView?.key){mapView.request++;mapView.mode='satellite';drawMap();}};
let lastApplied=0;
async function refresh(){
  const gen=sequence, request=++lastRequest, started=Date.now();
  const data=await api('items'); if(gen!==sequence || request<lastApplied)return;
  lastApplied=request;
  borrowed=data.borrowed; el('desk').hidden=false; el('welcome').hidden=true; el('logout').hidden=false;el('new').hidden=borrowed;
  const enteringDesk = !lastRender;
  inventory=data.items;
  if (active && (borrowed || !inventory.some(i=>i.id===active && localWriter(i)))) stop();
  if (gpsIssue && (borrowed || !inventory.some(i=>i.id===gpsIssue.id && localWriter(i)))) clearGpsHelp();
  if (enteringDesk) paintScreen();
  updateTrial(data.items);
  if (mappedItem) {
    const fresh=inventory.find(i=>i.id===mappedItem.id);
    if (!fresh || !Number.isFinite(fresh.fix?.lat) || !Number.isFinite(fresh.fix?.lon)) clearMap();
    else if (fresh.fix.measured!==mappedItem.fix.measured) displayFix(fresh);
  }
  el('mode').textContent=borrowed?'Consultation temporaire · verrouillage automatique après 5 minutes.':'Les positions se mettent à jour à chaque nouveau signal.';
  el('accountSettings').hidden = borrowed;
  el('attach').hidden = data.hasPasskey;
  el('keyInfo').textContent = data.hasPasskey ? 'Une clé d’accès est enregistrée pour cet espace.'
    : 'Vous pouvez ajouter une clé d’accès pour vous connecter avec votre appareil.';
  for(const item of data.items){
    const current=item.fix?.measured||0;
    if(item.fix?.source!=='manual' && item.lost && current && seenSignals.has(item.id) && current>seenSignals.get(item.id))
      tell('Nouveau signal reçu pour « '+item.name+' ».');
    seenSignals.set(item.id,current);
  }
  const view=JSON.stringify([data.items,borrowed,active,trial && !trial.done,data.items.map(i=>!!writerFor(i.id)),data.items.map(i=>i.fix && Date.now()/1000-i.fix.measured>3600)]);
  if(view!==lastRender){
    renderItems();
    lastRender=view;
  }
  clearTimeout(deadline);deadline=setTimeout(()=>{endSession();tell('Votre espace est verrouillé.');},Math.max(0,started+data.remaining*1000-Date.now()));
  clearInterval(interval);
  if (!document.hidden) interval=setInterval(()=>refresh().catch(e=>tell(e.message)),(trial && !trial.done) || data.items.some(i=>i.lost)?5000:30000);
}
function endSession() {
  lock();
  if (hosted) location.assign(signoutPath);
}
el('join').onclick = () => {
  chooseAccount('create');

};
el('login').onclick = () => chooseAccount('login');
el('showPassword').onclick=()=>{
  const show=el('password').type==='password';
  el('password').type=el('confirmation').type=show?'text':'password';
  el('showPassword').setAttribute('aria-pressed',String(show));
  el('showPassword').textContent=show?'Masquer le mot de passe':'Afficher le mot de passe';
};
el('accountForm').onsubmit = e => { e.preventDefault(); submitAccount(); };
el('backAuth').onclick = () => { resetAuth(); el('join').focus(); };
el('legacyLogin').onclick = () => prepareKey('login');
el('attach').onclick = () => prepareKey('attach');
el('confirmKey').onclick = confirmKey;
el('cancelKey').onclick = closeKeyDialog;
el('keyDialog').addEventListener('cancel', e => { e.preventDefault(); closeKeyDialog(); });
el('copySite').onclick = copySiteAddress;
el('logout').onclick = async () => {
  lock();
  try { await api('logout',{}); tell('Espace verrouillé.'); }
  catch { tell('Espace verrouillé sur cet appareil. La session serveur expirera automatiquement.'); }
  finally { if (hosted) location.assign(signoutPath); }
};
let quickKind;
function openObjectForm(kind) {
  el('add').reset();
  if ((kind==='phone' || !kind) && (!mobileSystem || (family && family!==mobileSystem))) kind='phone-remote';
  el('kind').querySelector('option[value="phone"]').disabled=!mobileSystem;
  el('remoteSystem').value=family || '';
  quickKind = kind;
  if (kind) {
    el('kind').value = kind;
    el('name').value = ['phone','phone-remote'].includes(kind) ? 'Mon téléphone' : 'Mes clés';
  }
  el('kind').onchange();
  el('formError').textContent='';
  el('form').showModal();
}
el('new').onclick=()=>openObjectForm(screen==='key'?'key-manual':screen==='phone'?'phone':undefined);
el('cancel').onclick=()=>el('form').close();
el('kind').onchange=()=>{const kind=el('kind').value,key=kind==='key';el('remoteSystemLabel').hidden=kind!=='phone-remote';el('claimLabel').hidden=!key;el('claim').required=key;el('hint').hidden=false;
  el('hint').textContent=key?'Utilisez le code de votre balise GPS Sécurité. Pour un AirTag, ouvrez l’app Localiser d’Apple.'
    :kind==='key-manual'?'Vous pourrez noter où vous avez laissé vos clés et associer une balise plus tard.'
    :kind==='phone-remote'?'Créez la fiche ici. Pour recevoir un nouveau signal, vous devrez ensuite ouvrir ce compte et associer la fiche sur le téléphone concerné.'
    :'Source GPS : cet appareil ('+systemName(mobileSystem)+'). La transmission nécessite votre accord et une page ouverte.';};
el('add').onsubmit=async e=>{
  e.preventDefault();const submit=el('add').querySelector('button.primary');if(submit.disabled)return;submit.disabled=true;
  try{
    const body={name:el('name').value.trim(),kind:el('kind').value};
    if(el('kind').value==='key')body.claim=el('claim').value.trim();
    if(body.kind==='phone' || body.kind==='phone-remote') body.platform=body.kind==='phone'?mobileSystem:el('remoteSystem').value;
    const item=await api('items',body);
    if(item.writer && !rememberSource(item.id,item.writer)) tell('Téléphone associé pour cet onglet. Le navigateur bloque la mémorisation sur cet appareil.');
    el('form').close();await refresh();
    if (quickKind === 'key-manual' && body.kind === quickKind && !borrowed && !el('desk').hidden)
      editKey(item,'landmark');
  }catch(e){el('formError').textContent=e.message;}finally{submit.disabled=false;}
};
window.addEventListener('pagehide',()=>lock(true));
window.addEventListener('pageshow',async()=>{const gen=sequence;try {const state=await api('session');if(state.signedIn && gen===sequence)await refresh();}catch(e){tell(e.message);}});

document.addEventListener('visibilitychange',()=>{
  if (document.hidden) clearInterval(interval);
  else if (!el('desk').hidden) refresh().catch(e=>tell(e.message));
});
