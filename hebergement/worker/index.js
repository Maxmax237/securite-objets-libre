import {generateRegistrationOptions, generateAuthenticationOptions, verifyRegistrationResponse, verifyAuthenticationResponse} from '@simplewebauthn/server';
import assistSchema from '../drizzle/0004_item_assistance.sql' with {type:'text'};
import assistanceClient from '../../static/assistance.mjs' with {type:'text'};
import html from '../../static/index.html';
import {ensureDetails, identifier} from './details.js';
import {ensureProfiles, newVerifier, matchesPassword} from './passwords.js';
import css from '../../static/style.css';
import client from '../../static/app.js' with {type:'text'};

import assistant from '../../static/assistant.mjs' with {type:'text'};
import recovery from '../../static/recovery.mjs' with {type:'text'};
import qr from '../../static/vendor/qrcode.mjs' with {type:'text'};

const page = html.replace('<html lang="fr">', '<html lang="fr" data-account="chatgpt">');
const assets = new Map([['/',[page,'text/html']],['/index.html',[page,'text/html']],['/style.css',[css,'text/css']],['/app.js',[client,'text/javascript']],['/assistance.mjs',[assistanceClient,'text/javascript']],['/assistant.mjs',[assistant,'text/javascript']],['/recovery.mjs',[recovery,'text/javascript']],['/vendor/qrcode.mjs',[qr,'text/javascript']]]);
const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Permissions-Policy':'geolocation=(self)','Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; frame-src https://www.openstreetmap.org https://www.google.com; form-action 'self'"};
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const random = () => encode(crypto.getRandomValues(new Uint8Array(32))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const utf8 = new TextEncoder();
const hash = async s => encode(await crypto.subtle.digest('SHA-256',utf8.encode(s)));
const now = () => Math.floor(Date.now()/1000);
function fail(status,message='Accès refusé') {throw Response.json({detail:message},{status,headers});}
function reply(data,cookies=[]) {
  const response=Response.json(data,{headers});
  for(const c of cookies) response.headers.append('Set-Cookie',c);
  return response;
}
function cookie(name,value,ttl) {return name+'='+value+'; Max-Age='+ttl+'; Path=/; Secure; HttpOnly; SameSite=Strict';}
function readCookie(request,name) {
  const entry=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));
  return entry?.slice(name.length+1)||'';
}
async function crypt(key, payload, encrypt) {
  const aes=await crypto.subtle.importKey('raw',decode(key),'AES-GCM',false,[encrypt?'encrypt':'decrypt']);
  if(encrypt){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    return encode(iv)+'.'+encode(await crypto.subtle.encrypt({name:'AES-GCM',iv},aes,utf8.encode(JSON.stringify(payload))));
  }
  const [iv,cipher]=payload.split('.');
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv)},aes,decode(cipher))));
}
function coordinates(data) {
  const {lat, lon, accuracy, measured} = data;
  if (![lat,lon,accuracy,measured].every(Number.isFinite) || Math.abs(lat)>90 || Math.abs(lon)>180 ||
      accuracy<=0 || accuracy>100000 || measured<now()-86400 || measured>now()+5)
    fail(422,'Position ou date de mesure invalide.');
  return {lat,lon,accuracy,measured};
}
const assistanceSchemas=new WeakMap();
async function ensureAssistance(db) {
  if (!assistanceSchemas.has(db)) {
    const sql=assistSchema.split('--> statement-breakpoint').map(x=>db.prepare(x.trim()).bind());
    const ready=db.batch(sql);
    assistanceSchemas.set(db,ready);
    try {await ready;} catch(error) {assistanceSchemas.delete(db);throw error;}
  }
  return assistanceSchemas.get(db);
}
async function handle(req, env, accountProvider, identity) {
  const url=new URL(req.url), path=url.pathname;
  if(req.method==='GET' && assets.has(path)){
    let [body,type]=assets.get(path);
    if (type==='text/html' && accountProvider==='cloudflare')
      body=body.replace('data-account="chatgpt"','data-account="cloudflare"').replaceAll('compte ChatGPT autorisé','compte autorisé').replace('/signin-with-chatgpt?return_to=%2F','/').replace('Me connecter avec ChatGPT','Me reconnecter');
    return new Response(body,{headers:{...headers,'Content-Type':type+'; charset=utf-8'}});
  }
  if(!path.startsWith('/api/'))fail(404);
  const post=req.method==='POST';
  if(post && path!=='/api/fix' && req.headers.get('Origin')!==url.origin)fail(403);
  const q=(sql,...values)=>env.DB.prepare(sql).bind(...values);
  const tenant = identity || 'service';
  const tokenHash=async name=>hash(readCookie(req,name));
  let body={};
  if(post){
    const raw=await req.text(); if(raw.length>65536)fail(413);
    try{body=JSON.parse(raw);}catch{fail(400);}
    if(!body||typeof body!=='object')fail(400);
  }
  const sessionID = await tokenHash('securite_session');
  const activeSession = () => q('SELECT * FROM sessions WHERE id=? AND tenant=? AND expires>?', sessionID, tenant, now()).first();
  async function openSession(owner, guest) {
    const ttl = guest ? 300 : 1800, token = random();
    await env.DB.batch([
      q('DELETE FROM sessions WHERE id=? OR expires<=?', sessionID, now()),
      q('INSERT INTO sessions(id,tenant,owner,expires,guest) VALUES(?,?,?,?,?)', await hash(token), tenant, owner, now()+ttl, guest ? 1 : 0)
    ]);
    return reply({ok:true}, [cookie('securite_session', token, ttl), cookie('securite_nonce', '', 0)]);
  }
  if (req.method === 'GET' && path === '/api/session') {
    return reply({signedIn:!!await activeSession()});
  }
  if (post && ['/api/account/register','/api/account/password'].includes(path)) {
    if (!identity) fail(401,'Connectez-vous au pilote avec votre adresse autorisée.');
    const register = path.endsWith('/register');
    const username = typeof body.username === 'string' ? body.username.trim().normalize('NFKC').toLowerCase() : '';
    const password = body.password;
    if (!username || username.length > 64 || typeof password !== 'string' || !password.length || password.length > 128)
      fail(422,'Renseignez votre nom et votre mot de passe.');
    if (register && ([...password].length < 12 || password !== body.confirmation))
      fail(422,'Utilisez au moins 12 caractères et confirmez le même mot de passe.');
    await ensureProfiles(env.DB);
    if (register) {
      if (await q('SELECT 1 FROM password_profiles WHERE tenant=?',tenant).first())
        fail(409,'Vous avez déjà un compte. Choisissez « Me connecter ».');
      const {salt,verifier} = await newVerifier(password);
      const results = await env.DB.batch([
        q('INSERT INTO accounts(tenant,owner) VALUES(?,?) ON CONFLICT(tenant) DO NOTHING',tenant,random()),
        q('INSERT INTO password_profiles(tenant,username,salt,verifier) VALUES(?,?,?,?) ON CONFLICT(tenant) DO NOTHING',tenant,username,salt,verifier)
      ]);
      if (!results[1].meta.changes) fail(409,'Vous avez déjà un compte. Choisissez « Me connecter ».');
      return reply({ok:true});
    }
    const instant = now();
    const record = await q(`UPDATE password_profiles SET
      attempts=CASE WHEN window_end<=? THEN 1 ELSE attempts+1 END,
      window_end=CASE WHEN window_end<=? THEN ? ELSE window_end END
      WHERE tenant=? AND (attempts<12 OR window_end<=?) RETURNING *`,
      instant,instant,instant+300,tenant,instant).first();
    if (!record) {
      if (await q('SELECT 1 FROM password_profiles WHERE tenant=?',tenant).first())
        fail(429,'Trop de tentatives. Réessayez dans cinq minutes.');
      fail(401,'Si vous utilisiez le premier pilote, choisissez « Créer mon compte » pour définir votre mot de passe et retrouver vos objets.');
    }
    if (record.username !== username || !await matchesPassword(record,password))
      fail(401,'Nom ou mot de passe incorrect.');
    await q('UPDATE password_profiles SET attempts=0,window_end=0 WHERE tenant=?',tenant).run();
    const account = await q('SELECT owner FROM accounts WHERE tenant=?',tenant).first();
    return openSession(account.owner,body.borrowed === true);
  }
  if (post && (path === '/api/account/create' || path === '/api/account/login')) {
    if (!identity) fail(401, 'Connectez-vous au site avec le compte autorisé.');
    await ensureProfiles(env.DB);
    if (await q('SELECT 1 FROM password_profiles WHERE tenant=?',tenant).first()) fail(401,'Connectez-vous avec votre nom et votre mot de passe.');
    const create = path === '/api/account/create';
    if (create) {
      await q('INSERT INTO accounts(tenant,owner) VALUES(?,?) ON CONFLICT(tenant) DO NOTHING', identity, random()).run();
    }
    const account = await q('SELECT owner FROM accounts WHERE tenant=?', identity).first();
    if (!account) fail(404, 'Aucun espace créé avec ce compte. Si vous avez déjà une clé d’accès, choisissez « Utiliser ma clé d’accès ».');
    return openSession(account.owner, !create && body.borrowed !== false);
  }
  const auth=path.match(/^\/api\/auth\/(join|attach|login)\/(start|finish)$/);
  if(post && auth){
    const [,kind,step]=auth, rpID=url.hostname;
    const attach = kind === 'attach', register = kind !== 'login';
    const current = attach ? await activeSession() : null;
    if (attach && (!current || current.guest)) fail(current ? 403 : 401);
    const challengeID = value => hash(attach ? value + ':' + sessionID : value);
    if(step==='start'){
      const owner=attach ? current.owner : random(), nonce=random();
      const opts=register?await generateRegistrationOptions({rpName:'Sécurité',rpID,userName:'Espace '+owner.slice(0,8),userDisplayName:'Sécurité · '+owner.slice(0,8),userID:utf8.encode(owner),attestationType:'none',authenticatorSelection:{residentKey:'required',userVerification:'required'}}):await generateAuthenticationOptions({rpID,userVerification:'required'});
      await env.DB.batch([q('DELETE FROM challenges WHERE expires<=?',now()),q('DELETE FROM sessions WHERE expires<=?',now()),q('INSERT INTO challenges(id,tenant,owner,kind,challenge,expires) VALUES(?,?,?,?,?,?)',await challengeID(nonce),tenant,owner,kind,opts.challenge,now()+180)]);
      return reply(opts,[cookie('securite_nonce',nonce,180)]);
    }
    const c=await q('DELETE FROM challenges WHERE id=? AND tenant=? AND kind=? AND expires>? RETURNING *',await challengeID(readCookie(req,'securite_nonce')),tenant,kind,now()).first();
    if(!c || (attach && c.owner !== current.owner))fail(403);
    let owner=c.owner;
    const args={response:body.credential,expectedChallenge:c.challenge,expectedOrigin:url.origin,expectedRPID:rpID,requireUserVerification:true};
    if(register){
      let proof;
      try{proof=await verifyRegistrationResponse(args);}catch{fail(403);}
      if(!proof.verified)fail(403);
      const cred=proof.registrationInfo.credential;
      if (attach) {
        const added = await q(`INSERT INTO credentials(id,tenant,owner,pub,counter)
          SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM sessions WHERE id=? AND tenant=? AND owner=? AND guest=0 AND expires>?)
          AND NOT EXISTS (SELECT 1 FROM credentials WHERE tenant=? AND owner=?)`,
          cred.id, tenant, owner, encode(cred.publicKey), cred.counter, sessionID, tenant, owner, now(), tenant, owner).run();
        if (!added.meta.changes) fail(409, 'Votre session a changé ou une clé est déjà enregistrée.');
        return reply({ok:true}, [cookie('securite_nonce','',0)]);
      }
      await q('INSERT INTO credentials(id,tenant,owner,pub,counter) VALUES(?,?,?,?,?)',cred.id,tenant,owner,encode(cred.publicKey),cred.counter).run();
    }else{
      const cred=await q('SELECT * FROM credentials WHERE id=? AND tenant=?',body.credential?.id||'',tenant).first();
      if(!cred)fail(403);
      let proof;
      try{proof=await verifyAuthenticationResponse({...args,credential:{id:cred.id,publicKey:decode(cred.pub),counter:cred.counter}});}catch{fail(403);}
      if(!proof.verified)fail(403);
      const updated=await q('UPDATE credentials SET counter=? WHERE id=? AND counter=?',proof.authenticationInfo.newCounter,cred.id,cred.counter).run();
      if(!updated.meta.changes)fail(403);
      owner=cred.owner;
    }
    return openSession(owner, kind === 'login' && body.borrowed !== false);
  }
  if(post && path==='/api/logout'){
    await q('DELETE FROM sessions WHERE id=?',await tokenHash('securite_session')).run();
    return reply({ok:true},[cookie('securite_session','',0)]);
  }
  if(post && path==='/api/fix'){
    const auth=req.headers.get('Authorization')||'';
    if(!auth.startsWith('Bearer '))fail(403);
    const {lat,lon,accuracy,measured}=coordinates(body);
    const writer=await hash(auth.slice(7));
    if(!await q('SELECT id FROM items WHERE owner IS NOT NULL AND writer=?',writer).first())fail(403);
    await q('UPDATE items SET fix=?,measured=? WHERE writer=? AND owner IS NOT NULL AND (measured IS NULL OR measured<?)',await crypt(env.POSITION_KEY,{lat,lon,accuracy,measured},true),measured,writer,measured).run();
    return reply({ok:true});
  }
  if (post && (path==='/api/help/read' || path==='/api/help/report')) {
    await ensureAssistance(env.DB);
    if (path==='/api/help/read') {
      if (typeof body.token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) fail(404,'Partage expiré ou arrêté.');
      const row=await q('SELECT share_box,expires FROM item_assistance WHERE share_hash=? AND expires>?',await hash(body.token),now()).first();
      if (!row) fail(404,'Partage expiré ou arrêté.');
      const {point,name}=await crypt(env.POSITION_KEY,row.share_box,false);
      return reply({point,name,expires:row.expires});
    }
    const code=typeof body.code==='string'?body.code.replace(/[ -]/g,'').toUpperCase():'';
    if (!/^[A-F0-9]{20}$/.test(code)) fail(422,'Vérifiez le code de l’étiquette.');
    if (typeof body.note!=='string' || body.note.trim().length>160) fail(422,'Le lieu doit tenir en 160 caractères.');
    const note=body.note.trim(), point=body.point==null ? null : coordinates(body.point);
    if (!note && !point) fail(422,'Indiquez un lieu ou ajoutez votre position.');
    const at=now();
    const change=await q('UPDATE item_assistance SET report=?,received=? WHERE tag_hash=? AND (received IS NULL OR received<=?)',
      await crypt(env.POSITION_KEY,{note,point,at},true),at,await hash(code),at-60).run();
    if (!change.meta.changes) fail(409,'Vérifiez le code ou attendez une minute après le dernier signalement.');
    return reply({ok:true});
  }
  const s=await activeSession();
  if(!s)fail(401,'Session expirée');
  if (req.method==='GET' && path==='/api/maps') {
    const key=env.GOOGLE_MAPS_EMBED_KEY;
    return reply({embedKey:typeof key==='string' && /^AIza[A-Za-z0-9_-]{35}$/.test(key) ? key : null});
  }
  if(req.method==='GET' && path==='/api/items'){
    await Promise.all([ensureDetails(env.DB),ensureAssistance(env.DB)]);
    const {results}=await q('SELECT a.report,i.id,i.name,i.kind,i.lost,i.fix,d.platform,d.identifiers FROM items i LEFT JOIN item_details d ON d.item=i.id LEFT JOIN item_assistance a ON a.item=i.id WHERE i.owner=? ORDER BY i.name',s.owner).all();
    const hasPasskey = !!await q('SELECT 1 FROM credentials WHERE tenant=? AND owner=? LIMIT 1',tenant,s.owner).first();
    return reply({borrowed:!!s.guest,hasPasskey,remaining:Math.max(0,s.expires-now()),items:await Promise.all(results.map(async r=>({...r, report:!s.guest && r.report ? await crypt(env.POSITION_KEY,r.report,false) : null, identifiers:!s.guest && r.identifiers ? await crypt(env.POSITION_KEY,r.identifiers,false) : null,lost:!!r.lost,fix:r.fix?await crypt(env.POSITION_KEY,r.fix,false):null})))});
  }
  if (post && path === '/api/items/identify') {
    const method = body.method;
    const search = identifier(method,body.value);
    if (!['imei','tel','email'].includes(method) || !search) fail(422,'Vérifiez la valeur saisie et son format.');
    await ensureDetails(env.DB);
    const {results} = await q('SELECT i.id,d.identifiers FROM items i JOIN item_details d ON d.item=i.id WHERE i.owner=? AND d.identifiers IS NOT NULL',s.owner).all();
    const matches = [];
    for (const row of results) {
      const values = await crypt(env.POSITION_KEY,row.identifiers,false);
      if (values[method] === search) matches.push(row.id);
    }
    return reply({matches});
  }
  if(!post || s.guest)fail(403);
  const assist=path.match(/^\/api\/items\/([\w-]+)\/assistance$/);
  if (assist) {
    await ensureAssistance(env.DB);
    const id=assist[1];
    const item=await q('SELECT kind,fix,name FROM items WHERE id=? AND owner=?',id,s.owner).first();
    if (!item) fail(404,'Objet indisponible.');
    const action=body.action;
    if (action==='tag') {
      if (item.kind==='phone') fail(422,'Cette étiquette est réservée aux clés.');
      const code=Array.from(crypto.getRandomValues(new Uint8Array(10)),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
      await q(`INSERT INTO item_assistance(item,tag_hash,tag_box) SELECT id,?,? FROM items WHERE id=? AND owner=?
        ON CONFLICT(item) DO UPDATE SET tag_hash=excluded.tag_hash,tag_box=excluded.tag_box WHERE item_assistance.tag_hash IS NULL`,
        await hash(code),await crypt(env.POSITION_KEY,code,true),id,s.owner).run();
    } else if (action==='share') {
      const f=item.fix ? await crypt(env.POSITION_KEY,item.fix,false) : null;
      if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lon)) fail(409,'Aucun point à partager pour cet objet.');
      const token=random(), at=now(),point={lat:f.lat,lon:f.lon,accuracy:f.accuracy,measured:f.measured,source:f.source==='manual'?'manual':'gps'};
      await q(`INSERT INTO item_assistance(item,share_hash,share_box,expires) SELECT id,?,?,? FROM items WHERE id=? AND owner=?
        ON CONFLICT(item) DO UPDATE SET share_hash=excluded.share_hash,share_box=excluded.share_box,expires=excluded.expires
        WHERE item_assistance.expires IS NULL OR item_assistance.expires<=?`,await hash(token),
        await crypt(env.POSITION_KEY,{token,name:item.name,point},true),at+3600,id,s.owner,at).run();
    } else if (action==='stop-tag' || action==='stop-share') {
      const cols=action==='stop-tag'?'tag_hash=NULL,tag_box=NULL':'share_hash=NULL,share_box=NULL,expires=NULL';
      await q('UPDATE item_assistance SET '+cols+' WHERE item=?',id).run();
    } else if (action!=='status') fail(422,'Action inconnue.');
    const row=await q('SELECT tag_box,share_box,expires FROM item_assistance WHERE item=?',id).first();
    const share=row?.expires>now()?await crypt(env.POSITION_KEY,row.share_box,false):null;
    return reply({code:row?.tag_box?await crypt(env.POSITION_KEY,row.tag_box,false):null,token:share?.token||null,expires:share?row.expires:null});
  }
  if(path==='/api/items'){
    const name=typeof body.name==='string'?body.name.trim():'';
    if(!name||name.length>64)fail(422,'Nom invalide');
    if(body.claim!=null){
      if(typeof body.claim!=='string'||body.claim.length>128)fail(422);
      const row=await q('UPDATE items SET owner=?,name=?,claim=NULL WHERE claim=? AND owner IS NULL RETURNING id',s.owner,name,await hash(body.claim)).first();
      if(!row)fail(409,'Code invalide ou balise déjà associée');
      return reply(row);
    }
    if (body.kind === 'key-manual') {
      const id = random();
      await q('INSERT INTO items(id,name,owner,kind) VALUES(?,?,?,?)',id,name,s.owner,body.kind).run();
      return reply({id});
    }
    if (body.kind && !['phone','phone-remote'].includes(body.kind)) fail(422,'Type d’objet inconnu.');
    const platform = body.platform ?? '';
    if (!['','android','ios'].includes(platform)) fail(422,'Système de téléphone invalide.');
    const id=random(), writer=body.kind==='phone-remote' ? null : random();
    await ensureDetails(env.DB);
    await env.DB.batch([
      q("INSERT INTO items(id,name,owner,kind,writer) VALUES(?,?,?,'phone',?)",id,name,s.owner,writer ? await hash(writer) : null),
      q('INSERT INTO item_details(item,platform) VALUES(?,?)',id,platform)
    ]);
    return reply(writer ? {id,writer} : {id});
  }
  const source = path.match(/^\/api\/items\/([\w-]+)\/source$/);
  if (source) {
    if (!['ios','android'].includes(body.platform) || typeof body.writer!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(body.writer))
      fail(422,'Ouvrez la fiche depuis le téléphone à associer.');
    await ensureDetails(env.DB);
    const id=source[1], device=body.platform;
    const known=await q("SELECT d.platform FROM items i LEFT JOIN item_details d ON d.item=i.id WHERE i.id=? AND i.owner=? AND i.kind='phone'",id,s.owner).first();
    if (!known) fail(404,'Téléphone introuvable dans votre compte.');
    if (known.platform && known.platform!==device) fail(409,'Cette fiche correspond à un autre système.');
    const result=await env.DB.batch([
      q(`UPDATE items SET writer=? WHERE id=? AND owner=? AND kind='phone' AND NOT EXISTS
        (SELECT 1 FROM item_details WHERE item=? AND COALESCE(platform,'') NOT IN ('',?))`,await hash(body.writer),id,s.owner,id,device),
      q(`INSERT INTO item_details(item,platform) SELECT id,? FROM items WHERE id=? AND owner=? AND kind='phone'
        ON CONFLICT(item) DO UPDATE SET platform=excluded.platform WHERE COALESCE(item_details.platform,'')=''`,device,id,s.owner)
    ]);
    if (!result[0].meta.changes) fail(409,'La fiche a changé. Actualisez-la avant de continuer.');
    return reply({ok:true});
  }
  const details = path.match(/^\/api\/items\/([\w-]+)\/details$/);
  if (details) {
    if (!['','ios','android'].includes(body.platform)) fail(422,'Choisissez un système valide.');
    const values = {};
    for (const method of ['imei','tel','email']) {
      values[method] = identifier(method,body[method] ?? '');
      if (values[method] === null) fail(422,'Vérifiez le format du champ '+method+'.');
    }
    await ensureDetails(env.DB);
    const [revoked,result] = await env.DB.batch([
      q(`UPDATE items SET writer=NULL WHERE id=? AND owner=? AND kind='phone' AND writer IS NOT NULL
        AND COALESCE((SELECT platform FROM item_details WHERE item=?),'')<>?`,details[1],s.owner,details[1],body.platform),
      q(`INSERT INTO item_details(item,platform,identifiers)
      SELECT id,?,? FROM items WHERE id=? AND owner=? AND kind='phone'
      ON CONFLICT(item) DO UPDATE SET platform=excluded.platform,identifiers=excluded.identifiers`,
      body.platform,await crypt(env.POSITION_KEY,values,true),details[1],s.owner)
    ]);
    if (!result.meta.changes) fail(404,'Téléphone introuvable dans votre compte.');
    return reply({ok:true,sourceReset:!!revoked.meta.changes});
  }
  const keyAction = path.match(/^\/api\/items\/([\w-]+)\/(landmark|pair|configure)$/);
  if (keyAction) {
    const [,id,action] = keyAction;
    if (action === 'configure') {
      if (typeof body.writer !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.writer)) fail(422,'Secret de balise invalide.');
      const writer = await hash(body.writer);
      const updated = await q(`UPDATE items SET kind='key',writer=?,measured=NULL
        WHERE id=? AND owner=? AND kind='key-manual'`,writer,id,s.owner).run();
      if (!updated.meta.changes && !await q("SELECT id FROM items WHERE id=? AND owner=? AND kind='key' AND writer=?",id,s.owner,writer).first())
        fail(409,'Ce trousseau a déjà changé.');
      return reply({ok:true});
    }
    if (action === 'pair') {
      if (typeof body.claim !== 'string' || !body.claim.trim() || body.claim.length > 128) fail(422,'Code invalide.');
      // Claim the provisioned writer and replace only this owner's manual entry in one statement.
      const linked = await q(`UPDATE OR REPLACE items SET (id,owner,name,lost,fix) =
        (SELECT id,owner,name,lost,fix FROM items WHERE id=? AND owner=? AND kind='key-manual'),
        measured=NULL,claim=NULL WHERE owner IS NULL AND kind='key' AND claim=?
        AND EXISTS (SELECT 1 FROM items WHERE id=? AND owner=? AND kind='key-manual') RETURNING id`,
        id,s.owner,await hash(body.claim.trim()),id,s.owner).first();
      if (!linked) fail(409,'Association impossible. Vérifiez le code et le trousseau.');
      return reply({ok:true});
    }
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length>160 || (!note && !body.position)) fail(422,'Indiquez un lieu ou ajoutez votre position.');
    const position = body.position ? coordinates(body.position) : {};
    const landmark = {source:'manual',measured:now(),...position,note};
    const result = await q("UPDATE items SET fix=?,measured=? WHERE id=? AND owner=? AND kind='key-manual'",
      await crypt(env.POSITION_KEY,landmark,true),landmark.measured,id,s.owner).run();
    if (!result.meta.changes) fail(404,'Trousseau indisponible.');
    return reply({ok:true});
  }
  const act=path.match(/^\/api\/items\/([\w-]+)\/(remove|lost|found)$/);
  if(!act)fail(404);
  const [,id,action]=act;
  const result=action==='remove'?await q('DELETE FROM items WHERE id=? AND owner=?',id,s.owner).run():await q('UPDATE items SET lost=? WHERE id=? AND owner=?',action==='lost'?1:0,id,s.owner).run();
  if(!result.meta.changes)fail(404);
  return reply({ok:true});
}
export async function respond(req,env,provider,identity){
  try{return await handle(req,env,provider,identity);}catch(e){if(e instanceof Response)return e;return Response.json({detail:'Service temporairement indisponible'},{status:500,headers});}
}
export default {fetch(req,env){return respond(req,env,'chatgpt',req.headers.get('oai-authenticated-user-id'));}};
