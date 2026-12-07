const element=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
const stamp=seconds=>new Date(seconds*1000).toLocaleString('fr-FR');
const displayCode=raw=>raw.match(/.{1,4}/g).join('-');
const normalCode=s=>s.replace(/[ -]/g,'').toUpperCase();
function linkFor(kind,token) {return location.origin+'/#'+kind+'='+encodeURIComponent(token);}

export function mountAssistance(api) {
  const dialog=document.getElementById('helpDialog'), title=document.getElementById('helpHeading');
  const body=document.getElementById('helpBody'), message=document.getElementById('helpMessage');
  let generation=0, timer, expiry;
  function reset() {
    generation++;clearInterval(timer);clearTimeout(expiry);body.replaceChildren();message.textContent='';
  }
  function close(removeFragment=true) {
    reset();if(dialog.open)dialog.close();
    if (removeFragment && /^#(trouve|partage)=/.test(location.hash)) history.replaceState(null,'',location.pathname+location.search);
  }
  function start(heading) {
    reset();title.textContent=heading;if (!dialog.open) dialog.showModal();title.focus();
    return generation;
  }
  function action(label,handler,place=body) {
    const button=element('button',label);button.type='button';place.append(button);
    button.onclick=async()=>{
      const gen=generation;button.disabled=true;
      try {await handler();} catch(error) {if(gen===generation)message.textContent=error.message;}
      finally {button.disabled=false;}
    };return button;
  }
  function field(caption,value='',readonly=false) {
    const l=element('label',caption),i=element('input');
    i.value=value;i.readOnly=readonly;i.autocomplete='off';l.append(i);body.append(l);return i;
  }
  function copyField(caption,value) {
    const i=field(caption,value,true);
    action('Copier le lien',async()=>{
      try {await navigator.clipboard.writeText(value);message.textContent='Lien copié.';}
      catch {i.focus();i.select();message.textContent='Le lien est sélectionné. Utilisez Copier.';}
    });
  }
  function addPoint(p) {
    body.append(element('p','Latitude '+p.lat.toFixed(5)+' · longitude '+p.lon.toFixed(5)+' · précision estimée à '+Math.ceil(p.accuracy)+' m.'),
      element('p','Position mesurée le '+stamp(p.measured)+'.'));
    const surface=element('div');body.append(surface);
    action('Afficher les rues avec OpenStreetMap',()=>{
      const pad=Math.max(.003,Math.min(2,p.accuracy/55000));
      const box=[Math.max(-180,p.lon-pad),Math.max(-85,Math.min(84.99,p.lat-pad)),Math.min(180,p.lon+pad),Math.min(85,Math.max(-84.99,p.lat+pad))];
      const frame=element('iframe');frame.title='Carte du point';frame.referrerPolicy='no-referrer';
      frame.setAttribute('sandbox','allow-scripts allow-same-origin');
      frame.src='https://www.openstreetmap.org/export/embed.html?'+new URLSearchParams({bbox:box.join(','),layer:'mapnik',marker:p.lat+','+p.lon});
      surface.replaceChildren(frame);
    });
    body.append(element('small','Afficher les rues communique ce point à OpenStreetMap.'));
  }
  function showReport(item) {
    start('Signalement pour '+item.name);const r=item.report;
    body.append(element('p','Lieu signalé par une personne le '+stamp(r.at)+'.'));
    if(r.note)body.append(element('p',r.note));if(r.point)addPoint(r.point);
  }
  async function manage(item,kind) {
    const tag=kind==='tag',gen=start((tag?'Étiquette de signalement · ':'Partager un point · ')+item.name);
    const endpoint='items/'+item.id+'/assistance';
    async function change(mode){
      const state=await api(endpoint,{action:mode});
      if(gen!==generation)return;
      body.replaceChildren();message.textContent='';
      if(tag) {
        body.append(element('p','La personne qui trouve ces clés peut vous envoyer un lieu ou un point. Votre nom et votre numéro restent dans votre espace.'));
        if(!state.code){action('Créer mon étiquette',()=>change('tag'));return;}
        const {qrcode}=await import('./vendor/qrcode.mjs');if(gen!==generation)return;
        const url=linkFor('trouve',state.code), qr=qrcode(0,'M');qr.addData(url,'Byte');qr.make();
        const block=element('div');block.className='report-label';
        block.append(element('strong','Vous avez trouvé ces clés ?'),element('span',displayCode(state.code)));
        const canvas=element('canvas');canvas.setAttribute('aria-label','QR code pour signaler le trousseau');
        const side=qr.getModuleCount(),scale=6;canvas.width=canvas.height=(side+8)*scale;
        const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='black';
        for(let y=0;y<side;y++)for(let x=0;x<side;x++)if(qr.isDark(y,x))ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
        block.append(canvas,element('small',location.host));body.append(block);copyField('Lien à mettre sur le trousseau',url);
        action('Imprimer l’étiquette',()=>{document.body.classList.add('print-report');window.print();});
        action('Désactiver cette étiquette',()=>change('stop-tag'));
      } else {
        body.append(element('p','Le lien donne accès au nom de l’objet et à son dernier point au moment du partage. Toute personne qui le reçoit peut consulter ce point pendant une heure.'));
        if(!state.token){action('Créer le lien pour une heure',()=>change('share'));return;}
        body.append(element('p','Lecture seule jusqu’au '+stamp(state.expires)+'.'));copyField('Lien pour votre proche',linkFor('partage',state.token));
        action('Arrêter le partage',()=>change('stop-share'));
      }
    }
    try {await change('status');} catch(error){if(gen===generation)message.textContent=error.message;}
  }
  function report(code) {
    const gen=start('J’ai trouvé un trousseau');
    body.append(element('p','Indiquez où récupérer les clés. Vous pouvez ajouter une position si les clés sont avec vous. Le propriétaire verra votre signalement.'));
    const i=field('Lieu ou indication');i.maxLength=160;
    let point=null, submitted=false;
    const gps=action('Ajouter ma position une fois',async()=>{
      if(!navigator.geolocation)throw Error('GPS indisponible. Saisissez un lieu.');
      const loc=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{maximumAge:0,timeout:15000,enableHighAccuracy:true}))
        .catch(()=>{throw Error('Position indisponible. Vous pouvez envoyer un lieu écrit.');});
      if(gen!==generation || submitted)return;
      point={lat:loc.coords.latitude,lon:loc.coords.longitude,accuracy:Math.max(1,loc.coords.accuracy),measured:loc.timestamp/1000};
      message.textContent='Point prêt à envoyer · précision estimée à '+Math.ceil(point.accuracy)+' m.';
    });
    action('Envoyer le signalement',async()=>{
      if(!i.value.trim() && !point)throw Error('Indiquez un lieu ou ajoutez votre position.');
      await api('help/report',{code,note:i.value.trim(),point});submitted=true;
      if(gen!==generation)return;gps.disabled=true;body.replaceChildren();message.textContent='Signalement transmis au propriétaire.';
    });
  }
  async function shared(token) {
    const gen=start('Point partagé par un proche');let busy=false,initialized=false;
    async function load(){
      if(busy || gen!==generation)return;busy=true;
      try {
        const data=await api('help/read',{token});
        if(gen!==generation || initialized)return;initialized=true;
        title.textContent=data.name;body.append(element('p',(data.point.source==='manual'?'Repère enregistré':'Dernier signal reçu')+' au moment du partage.'));
        addPoint(data.point);body.append(element('p','Consultation jusqu’au '+stamp(data.expires)+'.'));
        expiry=setTimeout(()=>{if(gen===generation){start('Partage terminé');message.textContent='Le lien a expiré.';}},Math.max(0,data.expires*1000-Date.now()));
      } catch(error) {
        if(gen===generation){start('Consultation interrompue');message.textContent=error.message;}
      } finally {busy=false;}
    }
    timer=setInterval(load,15000);await load();
  }
  function openValue(raw) {
    let code=raw.trim();
    if(code.includes('://')){const url=new URL(code);if(url.origin!==location.origin)throw Error('Utilisez un lien de ce site.');code=url.hash.slice(1);}
    if(code.startsWith('partage='))code=code.slice(8);
    if(code.startsWith('trouve='))code=code.slice(7);
    if(/^[A-F0-9]{20}$/.test(normalCode(code)))return report(normalCode(code));
    if(/^[\w-]{43}$/.test(code))return shared(code);
    throw Error('Vérifiez le code de l’étiquette ou collez le lien partagé.');
  }
  document.getElementById('helpEntry').onclick=()=>{
    start('Ouvrir une étiquette ou un partage');const i=field('Code de l’étiquette ou lien reçu');
    action('Continuer',()=>openValue(i.value));
  };
  document.getElementById('helpClose').onclick=close;
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  window.addEventListener('afterprint',()=>document.body.classList.remove('print-report'));
  function fromHash(){if(/^#(trouve|partage)=/.test(location.hash)){try{openValue(location.hash.slice(1));}catch(e){start('Lien invalide');message.textContent=e.message;}}}
  window.addEventListener('hashchange',fromHash);window.addEventListener('pageshow',e=>{if(e.persisted)fromHash();});fromHash();
  return {manage,showReport,close};
}
