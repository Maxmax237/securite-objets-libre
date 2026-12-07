// Run after building the Worker. All identities, sessions and objects are test fixtures.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import worker from '../dist/server/index.js';

const sql = new DatabaseSync(':memory:');
const migrations = new URL('../drizzle/', import.meta.url);
for (const file of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort())
  sql.exec(readFileSync(new URL(file, migrations), 'utf8'));
function prepare(query) {
  return {bind(...args) {
    const stmt = sql.prepare(query);
    return {
      first: () => stmt.get(...args),
      all: () => ({results:stmt.all(...args)}),
      run: () => ({meta:stmt.run(...args)})
    };
  }};
}
const env = {DB:{prepare,batch:ops=>sqlTransaction(ops)}, POSITION_KEY:randomBytes(32).toString('base64')};
function sqlTransaction(ops) {
  sql.exec('BEGIN');
  try { const rows=ops.map(op=>op.run()); sql.exec('COMMIT'); return rows; }
  catch(error) { sql.exec('ROLLBACK'); throw error; }
}
const origin = 'https://securite.test';
function visitor(identity) {
  const cookies = new Map();
  return async (path, body, expected=200) => {
    const headers = new Headers({Origin:origin,Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ')});
    if (identity) headers.set('oai-authenticated-user-id', identity);
    const req = new Request(origin+'/api/'+path, {method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body)});
    const res = await worker.fetch(req,env);
    const data = await res.json();
    assert.equal(res.status,expected,path+' '+JSON.stringify(data.detail||''));
    for (const value of res.headers.getSetCookie()) {
      const [k,v] = value.split(';')[0].split('=');
      if (v) cookies.set(k,v); else cookies.delete(k);
    }
    return data;
  };
}
const a = visitor('account-a'), b = visitor('account-b');
const service = visitor(null);
await service('account/create',{},401);
await a('account/login',{},404);
await a('account/create',{});
assert.deepEqual((await a('items')).items,[]);
assert.equal((await a('items')).hasPasskey,false);
const phone = await a('items',{name:'Téléphone de test'});
// Retrying creation must return the same account including on another device.
const otherDevice = visitor('account-a');
await otherDevice('account/create',{});
assert.equal((await otherDevice('items')).items[0].id,phone.id);
await a('logout',{});
await a('account/login',{borrowed:false});
await b('account/create',{});
assert.deepEqual((await b('items')).items,[]);
const claim = randomBytes(24).toString('hex');
sql.prepare("INSERT INTO items(id,kind,claim) VALUES('objet-test','key',?)").run(createHash('sha256').update(claim).digest('base64'));
await a('items',{name:'Trousseau de test',claim});
await b('items',{name:'Trousseau de test',claim},409);

const {privateKey,publicKey} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const jwk = publicKey.export({format:'jwk'});
const credID = randomBytes(32);
const id = credID.toString('base64url');
const rpHash = createHash('sha256').update(new URL(origin).hostname).digest();
const cbor = v => Buffer.from(isoCBOR.encode(v));
const wrap = x => Buffer.from(x).toString('base64url');
const map = entries => new Map(entries);
function clientData(type,challenge) { return Buffer.from(JSON.stringify({type,origin,challenge})); }
const registration = await a('auth/attach/start',{});
const coseKey = cbor(map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]]));
const ad = Buffer.concat([rpHash,Buffer.from([0x45,0,0,0,0]),Buffer.alloc(16),Buffer.from([0,credID.length]),credID,coseKey]);
const attestation = cbor(map([['fmt','none'],['attStmt',new Map()],['authData',ad]]));
await a('auth/attach/finish',{credential:{id,rawId:id,type:'public-key',response:{
  clientDataJSON:wrap(clientData('webauthn.create',registration.challenge)),attestationObject:wrap(attestation)},clientExtensionResults:{}}});
assert((await a('items')).hasPasskey);
await a('logout',{});
const login = await a('auth/login/start',{});
const assertion = clientData('webauthn.get',login.challenge);
const signedData = Buffer.concat([rpHash,Buffer.from([5,0,0,0,1])]);
const signature = sign('sha256',Buffer.concat([signedData,createHash('sha256').update(assertion).digest()]),privateKey);
await a('auth/login/finish',{borrowed:true,credential:{id,rawId:id,type:'public-key',response:{
  clientDataJSON:wrap(assertion),authenticatorData:wrap(signedData),signature:wrap(signature)},clientExtensionResults:{}}});
const inventory = await a('items');
assert.equal(inventory.borrowed,true);
assert.deepEqual(inventory.items.map(x=>x.id).sort(),[phone.id,'objet-test'].sort());
await a('auth/attach/start',{},403);
await a('items',{name:'Objet'},403);
await a('logout',{});
await a('items',undefined,401);
await a('account/login',{borrowed:false});
assert.equal((await a('items')).items.length,2);
console.log('OK : compte sans clé, reconnexion, création répétée, comptes distincts, association ultérieure de balise et de clé d’accès, consultation temporaire.');
const key = await a('items',{kind:'key-manual',name:'Clés sans balise'});
const route = 'items/'+key.id;
await a(route+'/landmark',{note:'Sur la table'});
const borrowed = visitor('account-a');
await borrowed('account/login',{borrowed:true});
const lookup = async (session,id) => (await session('items')).items.find(x=>x.id===id);
assert.equal((await lookup(borrowed,key.id)).fix.note,'Sur la table');
await borrowed(route+'/landmark',{note:'Autre'},403);
await b(route+'/landmark',{note:'Autre'},404);
await a(route+'/landmark',{note:''},422);
const stamp = Date.now()/1000;
const position = {lat:0,lon:1,accuracy:12,measured:stamp};
await a(route+'/landmark',{note:'Lieu du test',position});
const claim2=randomBytes(24).toString('hex');
const secondWriter=randomBytes(32).toString('base64url');
const sha=value=>createHash('sha256').update(value).digest('base64');
sql.prepare("INSERT INTO items(id,kind,claim,writer) VALUES('beacon-test','key',?,?)").run(sha(claim2),sha(secondWriter));
await a(route+'/lost',{});
await a(route+'/pair',{claim:claim2});
let record=await lookup(borrowed,key.id);
assert.equal(record.kind,'key'); assert.equal(record.lost,true); assert.equal(record.fix.source,'manual');
assert.equal(record.fix.lat,0);
await a(route+'/pair',{claim:claim2},409);
async function transmit(writer,fix,status=200) {
  const res=await worker.fetch(new Request(origin+'/api/fix',{method:'POST',
    headers:{Authorization:'Bearer '+writer,'Content-Type':'application/json'},body:JSON.stringify(fix)}),env);
  assert.equal(res.status,status);
}
await transmit(secondWriter,{...position,lat:2,measured:stamp-20});
await transmit(secondWriter,{...position,lat:3,measured:stamp-30});
record=await lookup(borrowed,key.id);
assert.equal(record.fix.lat,2); assert.equal(record.fix.source,undefined);
await a(route+'/remove',{});
await transmit(secondWriter,position,403);
const programmable=await a('items',{kind:'key-manual',name:'Récepteur'});
const deviceSecret=randomBytes(32).toString('base64url');
const setup='items/'+programmable.id+'/configure';
await a(setup,{writer:deviceSecret}); await a(setup,{writer:deviceSecret});
await transmit(deviceSecret,position);
assert.equal((await lookup(borrowed,programmable.id)).fix.accuracy,12);
await transmit(phone.writer,position);
assert.equal((await lookup(borrowed,phone.id)).fix.measured,stamp);
console.log('OK — repère, consultation depuis une seconde session, association, signal GPS, ordre des mesures, révocation et émetteur programmable.');

// Upgrade an existing pilot without replacing its owner or its objects.
const upgraded = visitor('account-a');
const named = {username:'Max Test',password:'Mot-de-passe-pilote-26',confirmation:'Mot-de-passe-pilote-26'};
await upgraded('account/register',{...named,confirmation:'autre'},422);
assert.equal((await upgraded('session')).signedIn,false);
await upgraded('account/register',named);
assert.equal((await upgraded('session')).signedIn,false);
await upgraded('account/create',{},401);
await upgraded('account/login',{borrowed:false},401);
await upgraded('account/register',named,409);
await upgraded('account/password',{...named,password:'Incorrect'},401);
await upgraded('account/password',{...named,username:'MAX TEST'});
assert.equal((await upgraded('session')).signedIn,true);
assert.equal((await lookup(upgraded,phone.id)).name,'Téléphone de test');
const meta = {platform:'ios',imei:'123456789012345',tel:'+237 600 000 000',email:'Test@example.org'};
await upgraded('items/'+phone.id+'/details',meta);
assert.equal((await lookup(upgraded,phone.id)).platform,'ios');
assert.equal((await lookup(upgraded,phone.id)).identifiers.tel,'+237600000000');
const privateRow=sql.prepare('SELECT identifiers FROM item_details WHERE item=?').get(phone.id);
assert.ok(!privateRow.identifiers.includes(meta.imei));
const pguest=visitor('account-a');
await pguest('account/password',{...named,borrowed:true});
assert.equal((await lookup(pguest,phone.id)).identifiers,null);
await pguest('items/'+phone.id+'/details',meta,403);
for (const method of ['imei','tel','email']) {
  assert.deepEqual((await pguest('items/identify',{method,value:meta[method]})).matches,[phone.id]);
  assert.deepEqual((await b('items/identify',{method,value:meta[method]})).matches,[]);
}
await upgraded('items/identify',{method:'imei',value:'123'},422);
const other=visitor('account-c');
await other('account/register',named);
await other('account/password',named);
assert.deepEqual((await other('items')).items,[]);
const throttled=visitor('account-rate');
await throttled('account/register',named);
for(let i=0;i<12;i++) await throttled('account/password',{username:'incorrect',password:'incorrect'},401);
await throttled('account/password',named,429);
console.log('OK — inscription puis connexion, compte existant conservé, identifiants chiffrés, deux comptes isolés, consultation empruntée, limitation des tentatives.');

const remote=await upgraded('items',{kind:'phone-remote',platform:'android',name:'Mon autre téléphone'});
assert.equal(remote.writer,undefined);
const sourceRoute='items/'+remote.id+'/source';
const source={platform:'android',writer:randomBytes(32).toString('base64url')};
await pguest(sourceRoute,source,403);
await other(sourceRoute,source,404);
await upgraded(sourceRoute,{...source,platform:'ios'},409);
await upgraded(sourceRoute,source);
await upgraded(sourceRoute,source);
await transmit(source.writer,position);
const replacement={...source,writer:randomBytes(32).toString('base64url')};
await upgraded(sourceRoute,replacement);
await transmit(source.writer,position,403);
await transmit(replacement.writer,position);
assert.equal((await lookup(upgraded,remote.id)).fix.lat,position.lat);
const reset=await upgraded('items/'+remote.id+'/details',{platform:'ios',email:'test@example.org'});
assert.ok(reset.sourceReset);
await transmit(replacement.writer,position,403);
assert.equal((await lookup(upgraded,remote.id)).identifiers.email,'test@example.org');
console.log('OK — fiche distante, émetteur compatible, réassociation et changement de système.');

const ring=await upgraded('items',{kind:'key-manual',name:'Clés du pilote'});
const manage=(client,action,expected=200)=>client('items/'+ring.id+'/assistance',{action},expected);
await manage(upgraded,'share',409);
await manage(pguest,'tag',403);
await manage(other,'tag',404);
const label=await manage(upgraded,'tag');
assert.match(label.code,/^[A-F0-9]{20}$/);
assert.equal((await manage(upgraded,'tag')).code,label.code);
await service('help/report',{code:label.code,note:'Accueil du bâtiment',point:position});
const firstReport=(await lookup(upgraded,ring.id)).report;
assert.equal(firstReport.note,'Accueil du bâtiment');assert.equal(firstReport.point.lat,position.lat);
assert.equal((await lookup(upgraded,ring.id)).fix,null);
assert.equal((await lookup(pguest,ring.id)).report,null);
await service('help/report',{code:label.code,note:'Deuxième envoi'},409);
await upgraded('items/'+ring.id+'/landmark',{note:'Repère privé',position});
const share=await manage(upgraded,'share');
assert.equal((await manage(upgraded,'share')).token,share.token);
const firstShared=await service('help/read',{token:share.token});
assert.deepEqual(Object.keys(firstShared).sort(),['expires','name','point']);
assert.equal(firstShared.point.source,'manual');assert.equal(firstShared.point.note,undefined);
await upgraded('items/'+ring.id+'/landmark',{note:'Autre lieu',position:{...position,lat:9}});
assert.equal((await other('help/read',{token:share.token})).point.lat,position.lat);
await manage(upgraded,'stop-share');await service('help/read',{token:share.token},404);
const second=await manage(upgraded,'share');
assert.equal((await service('help/read',{token:second.token})).point.lat,9);
sql.prepare('UPDATE item_assistance SET expires=1 WHERE item=?').run(ring.id);
await service('help/read',{token:second.token},404);
const third=await manage(upgraded,'share');assert.notEqual(third.token,second.token);
await manage(upgraded,'stop-tag');await service('help/report',{code:label.code,note:'Accueil'},409);
await upgraded('items/'+ring.id+'/remove',{});await service('help/read',{token:third.token},404);
console.log('OK — étiquette, signalement distinct du GPS, accès propriétaire, point figé, expiration, révocation et suppression.');
