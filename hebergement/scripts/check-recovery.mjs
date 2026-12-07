import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import jsQR from 'jsqr';
import worker from '../dist/server/index.js';
import cloud from '../dist/cloudflare/index.js';
import {distanceToFix,draftAddress,makeTag,movementReading,phoneNumber,requestText} from '../../static/recovery.mjs';

assert.equal(phoneNumber('00 237 6 00 00 00 00'),'+237600000000');
assert.equal(draftAddress('sms','+237 600 000 000'),'sms:+237600000000');
const draft = new URL(draftAddress('email','test+mobile@example.org'));
assert.equal(draft.protocol,'mailto:');
assert.equal(decodeURIComponent(draft.pathname),'test+mobile@example.org');
assert.equal(draft.searchParams.get('body'),requestText);
for (const value of ['','123','+237;123','someone@example.org']) assert.throws(()=>phoneNumber(value));
for (const value of ['','test@example.org?x=1','test@example.org\nBcc:a@example.org'])
  assert.throws(()=>draftAddress('email',value));

const point = {lat:0,lon:0,accuracy:10};
const trial = {started:100, lastMeasured:95};
movementReading(trial,{...point,measured:99});
movementReading(trial,{...point,measured:110,source:'manual'});
assert.equal(trial.first,undefined);
movementReading(trial,{...point,measured:101});
movementReading(trial,{...point,lon:0.1,measured:101});
assert.equal(trial.latest,undefined);
movementReading(trial,{...point,lon:0.0001,measured:102});
assert.equal(trial.moved,false);
assert.equal(trial.uncertainty,20);
movementReading(trial,{...point,lon:0.001,measured:103});
assert.equal(trial.moved,true);
assert.equal(Math.round(trial.distance),111);
assert.match(distanceToFix(point,point),/zone d’incertitude/);
assert.match(distanceToFix(point,{...point,lon:1}),/111,2 km/);
assert.match(distanceToFix({...point,lon:179.99},{...point,lon:-179.99}),/2,2 km/);

const {qr,number}=await makeTag('+237 600 000 000');
const quiet=4, scale=5, side=(qr.getModuleCount()+2*quiet)*scale;
const pixels=new Uint8ClampedArray(side*side*4).fill(255);
for (let y=0;y<qr.getModuleCount();y++) for(let x=0;x<qr.getModuleCount();x++) {
  if(!qr.isDark(y,x))continue;
  for(let dy=0;dy<scale;dy++)for(let dx=0;dx<scale;dx++) {
    const at=4*((scale*(y+quiet)+dy)*side+scale*(x+quiet)+dx);
    pixels.fill(0,at,at+3);
  }
}
assert.equal(jsQR(pixels,side,side).data,'tel:'+number);
const origin='https://securite.example';
for (const path of ['/','/app.js','/recovery.mjs','/vendor/qrcode.mjs','/style.css']) {
  const res=await worker.fetch(new Request(origin+path),{});
  assert.equal(res.status,200);
  if(path.endsWith('mjs')) assert.match(res.headers.get('Content-Type'),/javascript/);
}
const ctx={access:{aud:'demo',getIdentity:async()=>({email:'test@example.org',user_uuid:'personal-id'})}};
const req=new Request(origin+'/',{headers:{'oai-authenticated-user-id':'ignored'}});
const env={DB:{},POSITION_KEY:'test'};
assert.equal((await cloud.fetch(req,env,{})).status,403);
assert.equal((await cloud.fetch(req,{},ctx)).status,503);
assert.equal((await cloud.fetch(req,env,{access:{aud:'demo',getIdentity:async()=>({})}})).status,403);
const home=await cloud.fetch(req,env,ctx);
assert.equal(home.status,200);assert.match(await home.text(),/data-account="cloudflare"/);
const html=readFileSync(new URL('../../static/index.html',import.meta.url),'utf8');
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
assert.equal(new Set(ids).size,ids.length);
for(const match of readFileSync(new URL('../../static/recovery.mjs',import.meta.url),'utf8').matchAll(/\bget\('([^']+)'\)/g))
  assert.ok(ids.includes(match[1]),match[1]);
console.log('OK — e-mail, SMS et numéro international, QR décodé, distance et incertitude, ressources servies et accès Cloudflare.');
const {classify}=await import('../../static/assistant.mjs');
for (const phrase of ['mon téléphone','mon téléphone à la maison','Je cherche mon iPhone','on a pris mon Tecno','Android']) assert.equal(classify(phrase),'phone');
for (const phrase of ['je ne retrouve plus mon trousseau','la clef de ma voiture','mes clés']) assert.equal(classify(phrase),'key');
for (const phrase of ['je suis perdu','téléphone et clés','mon portefeuille']) assert.equal(classify(phrase),null);
assert.ok(!/icloud\.com\/find|android\.com\/find|maps\.apple\.com/.test(html));
const appClient=readFileSync(new URL('../../static/app.js',import.meta.url),'utf8');
for(const match of appClient.matchAll(/\bel\('([^']+)'\)/g))assert.ok(ids.includes(match[1]),match[1]);
assert.match(appClient,/www\.openstreetmap\.org\/export\/embed.html/);
console.log('OK — intentions téléphone, clés et demande ambiguë, recherche et consultation dans la page.');
