export const requestText = 'Bonjour, je cherche mon téléphone. Si vous l’avez retrouvé, pourriez-vous me répondre avec le lieu où il se trouve, ou partager un point sur la carte si vous le souhaitez ? Merci.';

export function phoneNumber(input) {
  const value = input.trim().replace(/[ ().-]/g, '').replace(/^00/, '+');
  if (!/^\+[1-9]\d{6,14}$/.test(value)) throw Error('Saisissez le numéro avec son indicatif, par exemple +237 suivi des 9 chiffres.');
  return value;
}

export function draftAddress(channel, input) {
  if (channel === 'sms') return 'sms:' + phoneNumber(input);
  const email = input.trim();
  if (!/^[A-Za-z0-9.!#$%&'*+_=^{}|~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email) || email.length > 254)
    throw Error('Vérifiez l’adresse e-mail.');
  return 'mailto:' + encodeURIComponent(email).replace('%40','@') +
    '?subject=' + encodeURIComponent('Téléphone perdu') + '&body=' + encodeURIComponent(requestText);
}

function separationMeters(current, target) {
  const rad = value => value * Math.PI / 180;
  const a = Math.sin(rad(target.lat-current.lat)/2)**2 + Math.cos(rad(current.lat)) *
    Math.cos(rad(target.lat)) * Math.sin(rad(target.lon-current.lon)/2)**2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1,a)));
}

export function distanceToFix(current, target) {
  const meters = separationMeters(current, target);
  const uncertainty = current.accuracy + target.accuracy;
  if (!Number.isFinite(meters) || !Number.isFinite(uncertainty)) throw Error('Précision indisponible.');
  const format = value => value >= 1000 ? (value/1000).toLocaleString('fr-FR',{maximumFractionDigits:1})+' km' : Math.round(value)+' m';
  if (meters <= uncertainty) return 'Vous êtes dans la zone d’incertitude du point enregistré (environ '+format(uncertainty)+').';
  return 'Distance à vol d’oiseau du point enregistré : environ '+format(meters)+' (incertitude indicative '+format(uncertainty)+').';
}

export function movementReading(trial, fix) {
  if (!fix || fix.source === 'manual' ||
      ![fix.lat, fix.lon, fix.measured, fix.accuracy].every(Number.isFinite) ||
      fix.accuracy <= 0 || fix.measured < trial.started || fix.measured <= trial.lastMeasured) return;
  trial.lastMeasured = fix.measured;
  if (!trial.first) {
    trial.first = fix;
    return;
  }
  trial.latest = fix;
  trial.distance = separationMeters(trial.first, fix);
  trial.uncertainty = trial.first.accuracy + fix.accuracy;
  trial.moved = trial.distance > trial.uncertainty;
}

export async function makeTag(value) {
  const number = phoneNumber(value);
  const {qrcode} = await import('./vendor/qrcode.mjs');
  const qr = qrcode(0,'M');
  qr.addData('tel:'+number,'Byte');
  qr.make();
  return {number,qr};
}

function mountRecovery() {
  const get = id => document.getElementById(id);
  let channel, tagVersion = 0;
  function selectChannel(value) {
    channel = value;
    const sms = channel === 'sms';
    get('phoneLabel').hidden = !sms; get('emailLabel').hidden = sms;
    get('recoveryEmail').disabled = sms; get('recoveryTel').disabled = !sms;
    get('contactHeading').textContent = sms ? 'Contacter par numéro de téléphone' : 'Demander des nouvelles par e-mail';
    get('compose').textContent = sms ? 'Préparer le SMS' : 'Préparer l’e-mail';
    get('switchContact').textContent = sms ? 'Revenir à l’e-mail' : 'Sans réponse ou sans e-mail ? Essayer le SMS';
    get('contactStatus').textContent = sms ? 'Copiez le message, puis collez-le dans votre SMS avant l’envoi.' : '';

  }
  selectChannel('email');
  get('contactMessage').textContent = requestText;
  get('switchContact').onclick = () => {selectChannel(channel==='email'?'sms':'email'); get(channel==='sms'?'recoveryTel':'recoveryEmail').focus();};

  get('copyMessage').onclick = async () => {
    try { await navigator.clipboard.writeText(requestText); get('contactStatus').textContent='Message copié.'; }
    catch { get('contactStatus').textContent='Maintenez le doigt sur le message pour le copier.'; }
  };
  get('contactForm').onsubmit = e => {
    e.preventDefault();
    try {
      const recipient = get(channel==='email'?'recoveryEmail':'recoveryTel').value.trim();
      draftAddress(channel,recipient);
      get('contactStatus').textContent = 'Brouillon prêt pour '+recipient+'. Vous pouvez copier le message. Aucun envoi effectué.';
    } catch (error) { get('contactStatus').textContent=error.message; }
  };
  function clearTag() {
    tagVersion++;
    get('tagResult').hidden=true; get('tagCaption').textContent=''; get('tagStatus').textContent='';
    const canvas=get('tagCode'); canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
    document.body.classList.remove('print-tag');
  }
  get('tagNumber').oninput=clearTag;
  get('tagForm').onsubmit=async e=>{
    e.preventDefault(); clearTag(); const version=tagVersion;
    try {
      const {number,qr}=await makeTag(get('tagNumber').value);
      if (version!==tagVersion) return;
      const side=qr.getModuleCount(), scale=8, quiet=4, canvas=get('tagCode');
      canvas.width=canvas.height=(side+2*quiet)*scale;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='white'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.fillStyle='black';
      for(let y=0;y<side;y++) for(let x=0;x<side;x++)
        if(qr.isDark(y,x)) ctx.fillRect((x+quiet)*scale,(y+quiet)*scale,scale,scale);
      get('tagCaption').textContent=number; get('tagResult').hidden=false;
    } catch(error) { if(version===tagVersion)get('tagStatus').textContent=error.message; }
  };
  get('printReturnTag').onclick=()=>{document.body.classList.add('print-tag');window.print();};
  window.addEventListener('afterprint',()=>document.body.classList.remove('print-tag'));
  let fixVersion=0;
  function clearFinder() {
    fixVersion++;
    get('locateFinder').disabled=false;get('finderPoint').value='';
    get('finderResult').hidden=true;get('finderStatus').textContent='';
  }
  get('discardFinder').onclick=clearFinder;
  get('finder').addEventListener('toggle',()=>{if(!get('finder').open)clearFinder();});
  get('locateFinder').onclick=()=>{
    clearFinder();const version=fixVersion;
    if(!navigator.geolocation){get('finderStatus').textContent='GPS indisponible. Vous pouvez répondre avec un lieu écrit.';return;}
    get('locateFinder').disabled=true;get('finderStatus').textContent='Recherche de votre position…';
    navigator.geolocation.getCurrentPosition(pos=>{
      if(version!==fixVersion)return;
      const {latitude,longitude,accuracy}=pos.coords;
      get('finderPoint').value=latitude.toFixed(5)+', '+longitude.toFixed(5);
      get('locateFinder').disabled=false;get('finderResult').hidden=false;
      get('finderStatus').textContent='Point prêt, précision estimée à '+Math.ceil(accuracy)+' m. Vous décidez de son envoi.';
    },err=>{
      if(version!==fixVersion)return;
      get('locateFinder').disabled=false;
      get('finderStatus').textContent=(err.code===1?'Localisation refusée.':'Signal indisponible.')+' Vous pouvez répondre avec un lieu écrit.';
    },{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  };
  get('shareFinder').onclick=async()=>{
    const text=get('finderPoint').value;
    if(!text)return;
    try {
      await navigator.clipboard.writeText(text);
      get('finderStatus').textContent='Coordonnées copiées.';
    } catch(error){
      if(error.name!=='AbortError'){get('finderPoint').select();get('finderStatus').textContent='Copiez le lien affiché puis collez-le dans votre réponse.';}
    }
  };
  function reset() {
    clearFinder();get('finder').open=false;
    get('contactForm').reset();get('tagForm').reset();clearTag();selectChannel('email');
    get('recovery').querySelectorAll('details').forEach(part=>{part.open=false;});
  }
  window.addEventListener('pagehide',reset);
  window.addEventListener('recovery-reset',reset);
}
if (typeof document !== 'undefined') mountRecovery();
