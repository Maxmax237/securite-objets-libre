"""Sécurité — service personnel de localisation."""
import argparse
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator
from webauthn import (generate_registration_options, generate_authentication_options,
                      verify_registration_response, verify_authentication_response, options_to_json)
from webauthn.helpers.structs import (AuthenticatorSelectionCriteria, ResidentKeyRequirement,
                                      UserVerificationRequirement)

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("DATA_DIR", ROOT / "data"))
DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
ORIGIN = os.environ.get("ORIGIN", "http://localhost:8000").rstrip("/")
RP = urlsplit(ORIGIN).hostname
LOCAL = RP in {"localhost", "127.0.0.1"}
if not LOCAL and urlsplit(ORIGIN).scheme != "https":
    raise RuntimeError("HTTPS requis")
keyfile = DATA / "positions.key"
if not keyfile.exists():
    try:
        with os.fdopen(os.open(keyfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
            f.write(Fernet.generate_key())
    except FileExistsError:
        pass
cipher = Fernet(keyfile.read_bytes())
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
UV = UserVerificationRequirement.REQUIRED

def secret():
    return secrets.token_urlsafe(32)

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

@contextmanager
def database():
    db = sqlite3.connect(DATA / "securite.db", timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()

with database() as db:
    db.executescript("""
    CREATE TABLE IF NOT EXISTS accounts(username TEXT PRIMARY KEY, owner BLOB NOT NULL UNIQUE, salt BLOB NOT NULL, password_hash BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_limits(bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS item_details(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, platform TEXT, identifiers BLOB);
    CREATE TABLE IF NOT EXISTS credentials(id BLOB PRIMARY KEY, owner BLOB UNIQUE, pub BLOB, counter INTEGER);
    CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY, kind TEXT, owner BLOB, challenge BLOB, expires INTEGER);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, owner BLOB, expires INTEGER, guest INTEGER);
    CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, owner BLOB, name TEXT, kind TEXT,
        claim TEXT UNIQUE, writer TEXT UNIQUE, fix BLOB, measured REAL, lost INTEGER DEFAULT 0);
    """)

with database() as db:
    db.executescript("""
    CREATE TABLE IF NOT EXISTS item_assistance(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
        tag_hash TEXT UNIQUE, tag_box BLOB, report BLOB, received INTEGER, share_hash TEXT UNIQUE, share_box BLOB, expires INTEGER);
    """)

def sealed(value):
    return cipher.encrypt(json.dumps(value).encode())

def opened(value):
    return json.loads(cipher.decrypt(value)) if value else None

def deny(code=403):
    raise HTTPException(code, "Accès refusé" if code != 401 else "Session expirée")

@app.middleware("http")
async def protections(request, call_next):
    if request.method == "POST" and request.url.path != "/api/fix" and request.headers.get("origin") != ORIGIN:
        return JSONResponse({"detail":"Origine refusée"}, status_code=403)
    response = await call_next(request)
    response.headers.update({"Cache-Control":"no-store", "Referrer-Policy":"no-referrer",
        "X-Content-Type-Options":"nosniff", "Permissions-Policy":"geolocation=(self)",
        "Content-Security-Policy":"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src https://www.openstreetmap.org https://www.google.com; form-action 'self'"})
    return response

def session(db, req, edit=False):
    row = db.execute("SELECT * FROM sessions WHERE id=? AND expires>?", (digest(req.cookies.get("session","")),time.time())).fetchone()
    if not row:
        deny(401)
    if edit and row["guest"]:
        deny()
    return row

def open_session(db, req, res, owner, guest):
    token = secret()
    ttl = 300 if guest else 1800
    db.execute("DELETE FROM sessions WHERE id=? OR expires<=?", (digest(req.cookies.get("session","")),time.time()))
    db.execute("INSERT INTO sessions VALUES(?,?,?,?)", (digest(token),owner,time.time()+ttl,guest))
    res.delete_cookie("challenge")
    res.set_cookie("session",token,httponly=True,secure=not LOCAL,samesite="strict",max_age=ttl)
    return {"ok": True}


class AccountAccess(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)
    borrowed: bool = True
    confirmation: str | None = Field(default=None, max_length=128)


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=3, dklen=32, maxmem=64*1024*1024)


@app.post("/api/account/{action}")
def account(action: str, body: AccountAccess, req: Request, res: Response):
    if action not in ("create", "login", "password", "register"):
        deny(404)
    name = body.username.strip().casefold()
    create = action in ("register", "create")
    if action == "register" and body.password != body.confirmation:
        raise HTTPException(422, "Les mots de passe doivent être identiques.")
    if not name or (create and len(body.password) < 12):
        raise HTTPException(422, "Choisissez un identifiant et un mot de passe d’au moins 12 caractères.")
    with database() as db:
        instant = int(time.time())
        db.execute("DELETE FROM auth_limits WHERE expires<=?", (instant,))
        # Reserve attempts before deriving a password hash, including concurrent requests.
        for scope, limit in [("ip:" + req.client.host, 60), ("name:" + name, 12)]:
            count = db.execute("""INSERT INTO auth_limits VALUES(?,1,?) ON CONFLICT(bucket)
                DO UPDATE SET attempts=attempts+1 RETURNING attempts""",
                (digest(scope), instant + 300)).fetchone()[0]
            if count > limit:
                raise HTTPException(429, "Trop de tentatives. Réessayez dans cinq minutes.")
        record = db.execute("SELECT * FROM accounts WHERE username=?", (name,)).fetchone()
    salt = secrets.token_bytes(16) if create else (record["salt"] if record else bytes(16))
    password_digest = password_hash(body.password, salt)
    with database() as db:
        if create:
            owner = secrets.token_bytes(32)
            try:
                db.execute("INSERT INTO accounts VALUES(?,?,?,?)", (name, owner, salt, password_digest))
            except sqlite3.IntegrityError:
                raise HTTPException(409, "Cet identifiant est déjà utilisé. Connectez-vous ou choisissez-en un autre.")
        else:
            if not record or not secrets.compare_digest(record["password_hash"], password_digest):
                raise HTTPException(401, "Identifiant ou mot de passe incorrect.")
            owner = record["owner"]
        if action == "register":
            return {"ok": True}
        return open_session(db, req, res, owner, not create and body.borrowed)


def challenge_id(nonce, kind, req):
    if kind == "attach":
        return digest(nonce + ":" + digest(req.cookies.get("session", "")))
    return digest(nonce)


@app.post("/api/auth/{kind}/start")
def start(kind: str, req: Request, res: Response):
    if kind not in ("join","login","attach"):
        deny()
    owner = secrets.token_bytes(32)
    if kind == "attach":
        with database() as db:
            owner = session(db, req, True)["owner"]
    if kind != "login":
        options = generate_registration_options(rp_id=RP, rp_name="Sécurité", user_id=owner,
            user_name="Espace " + owner.hex()[:8], user_display_name="Sécurité · " + owner.hex()[:8],
            authenticator_selection=AuthenticatorSelectionCriteria(
                resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UV))
    else:
        options = generate_authentication_options(rp_id=RP, user_verification=UV)
    nonce = secret()
    with database() as db:
        for table in ("challenges", "sessions"):
            db.execute(f"DELETE FROM {table} WHERE expires<=?", (time.time(),))
        db.execute("INSERT INTO challenges VALUES(?,?,?,?,?)",(challenge_id(nonce,kind,req),kind,owner,options.challenge,time.time()+180))
    res.set_cookie("challenge",nonce,httponly=True,secure=not LOCAL,samesite="strict",max_age=180)
    return json.loads(options_to_json(options))

class Proof(BaseModel):
    credential: dict
    borrowed: bool = True

@app.post("/api/auth/{kind}/finish")
def finish(kind: str, body: Proof, req: Request, res: Response):
    with database() as db:
        row = db.execute("DELETE FROM challenges WHERE id=? AND kind=? AND expires>? RETURNING *",
            (challenge_id(req.cookies.get("challenge",""),kind,req),kind,time.time())).fetchone()
    if not row:
        deny()
    args = dict(credential=body.credential, expected_challenge=row["challenge"],
                expected_rp_id=RP, expected_origin=ORIGIN, require_user_verification=True)
    with database() as db:
        if kind == "attach" and session(db, req, True)["owner"] != row["owner"]:
            deny()
        try:
            if kind in ("join", "attach"):
                r = verify_registration_response(**args)
                owner = row["owner"]
                db.execute("INSERT INTO credentials VALUES(?,?,?,?)",(r.credential_id,owner,r.credential_public_key,r.sign_count))
            else:
                from webauthn.helpers import base64url_to_bytes
                key = db.execute("SELECT * FROM credentials WHERE id=?", (base64url_to_bytes(body.credential["rawId"]),)).fetchone()
                if not key:
                    deny()
                r = verify_authentication_response(**args, credential_public_key=key["pub"], credential_current_sign_count=key["counter"])
                owner = key["owner"]
                db.execute("UPDATE credentials SET counter=? WHERE id=?", (r.new_sign_count,key["id"]))
        except Exception:
            deny()
        if kind == "attach":
            res.delete_cookie("challenge")
            return {"ok": True}
        return open_session(db, req, res, owner, kind == "login" and body.borrowed)

@app.post("/api/logout")
def logout(req: Request, res: Response):
    with database() as db:
        db.execute("DELETE FROM sessions WHERE id=?", (digest(req.cookies.get("session","")),))
    res.delete_cookie("session")
    return {"ok":True}

@app.get("/api/session")
def session_status(req: Request):
    with database() as db:
        signed_in = db.execute("SELECT 1 FROM sessions WHERE id=? AND expires>?",
                               (digest(req.cookies.get("session", "")), time.time())).fetchone()
    return {"signedIn": bool(signed_in)}


@app.get("/api/items")
def inventory(req: Request):
    with database() as db:
        s = session(db,req)
        rows = db.execute("SELECT i.*,d.platform,d.identifiers,a.report FROM items i LEFT JOIN item_details d ON i.id=d.item LEFT JOIN item_assistance a ON a.item=i.id WHERE i.owner=? ORDER BY i.name",(s["owner"],)).fetchall()
        has_key = db.execute("SELECT 1 FROM credentials WHERE owner=?", (s["owner"],)).fetchone()
        return {"borrowed":bool(s["guest"]), "hasPasskey":bool(has_key), "remaining":max(0,int(s["expires"]-time.time())),
                "items":[{"id":r["id"],"name":r["name"],"kind":r["kind"],"lost":bool(r["lost"]),
                "report":opened(r["report"]) if not s["guest"] else None, "platform":r["platform"], "identifiers":json.loads(cipher.decrypt(r["identifiers"])) if r["identifiers"] and not s["guest"] else None,
                "fix":json.loads(cipher.decrypt(r["fix"])) if r["fix"] else None} for r in rows]}

@app.get("/api/maps")
def maps_config(req: Request):
    with database() as db:
        session(db,req)
    key = os.getenv("GOOGLE_MAPS_EMBED_KEY", "")
    return {"embedKey":key if re.fullmatch(r"AIza[A-Za-z0-9_-]{35}",key) else None}

class Item(BaseModel):
    name: str = Field(min_length=1,max_length=64)
    kind: str = "phone"
    platform: str = Field(default="", pattern="^(ios|android|)$")
    claim: str | None = Field(default=None,max_length=128)
    @field_validator("name")
    @classmethod
    def clean(cls,v):
        if not v.strip():
            raise ValueError("Nom vide")
        return v.strip()

@app.post("/api/items")
def add(body: Item, req: Request):
    with database() as db:
        s = session(db,req,True)
        if body.claim is not None:
            row = db.execute("UPDATE items SET owner=?,name=?,claim=NULL WHERE claim=? AND owner IS NULL RETURNING id",
                (s["owner"],body.name,digest(body.claim))).fetchone()
            if not row:
                raise HTTPException(409,"Code invalide ou balise déjà associée")
            return {"id":row["id"]}
        if body.kind == "key-manual":
            item = secret()
            db.execute("INSERT INTO items(id,owner,name,kind) VALUES(?,?,?,?)", (item,s["owner"],body.name,body.kind))
            return {"id":item}
        if body.kind not in ("phone", "phone-remote"):
            raise HTTPException(422, "Type d’objet inconnu.")
        item = secret()
        writer = secret() if body.kind == "phone" else None
        db.execute("INSERT INTO items(id,owner,name,kind,writer) VALUES(?,?,?,?,?)",
                   (item,s["owner"],body.name,"phone",digest(writer) if writer else None))
        db.execute("INSERT INTO item_details(item,platform) VALUES(?,?)", (item,body.platform))
        return {"id":item,"writer":writer} if writer else {"id":item}

class PhoneSource(BaseModel):
    platform: str = Field(pattern="^(ios|android)$")
    writer: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")

@app.post("/api/items/{item}/source")
def associate_phone_source(item: str, body: PhoneSource, req: Request):
    with database() as db:
        owner = session(db,req,True)["owner"]
        record = db.execute("""SELECT d.platform FROM items i LEFT JOIN item_details d ON d.item=i.id
            WHERE i.id=? AND i.owner=? AND i.kind='phone'""", (item,owner)).fetchone()
        if not record:
            raise HTTPException(404, "Téléphone introuvable dans votre compte.")
        if record["platform"] and record["platform"] != body.platform:
            raise HTTPException(409, "Cette fiche correspond à un autre système.")
        db.execute("UPDATE items SET writer=? WHERE id=? AND owner=?", (digest(body.writer),item,owner))
        db.execute("""INSERT INTO item_details(item,platform) VALUES(?,?)
            ON CONFLICT(item) DO UPDATE SET platform=excluded.platform""", (item,body.platform))
        return {"ok":True}

def identifier(method, value):
    value = value.strip()
    if not value:
        return ""
    if method == "tel":
        value = re.sub(r"[ ().-]", "", value)
        value = re.sub(r"^00", "+", value)
    patterns = {"imei":r"[0-9]{15}", "tel":r"\+[1-9][0-9]{6,14}", "email":r"[^\s@]+@[^\s@]+\.[^\s@]+"}
    if method not in patterns or not re.fullmatch(patterns[method], value):
        raise HTTPException(422, "Vérifiez la valeur saisie et son format.")
    return value.lower() if method == "email" else value

class PhoneDetails(BaseModel):
    platform: str = Field(pattern="^(ios|android|)$")
    tel: str = Field(default="",max_length=32)
    imei: str = Field(default="",max_length=15)
    email: str = Field(default="",max_length=254)

class Identification(BaseModel):
    method: str = Field(pattern="^(tel|imei|email)$")
    value: str = Field(min_length=1,max_length=254)

@app.post("/api/items/identify")
def identify(body: Identification, req: Request):
    with database() as db:
        owner = session(db,req)["owner"]
        value = identifier(body.method, body.value)
        if not value:
            raise HTTPException(422, "Renseignez la valeur à rechercher.")
        rows = db.execute("SELECT d.item,d.identifiers FROM item_details d JOIN items i ON i.id=d.item WHERE i.owner=? AND d.identifiers IS NOT NULL",(owner,))
        return {"matches":[r["item"] for r in rows if json.loads(cipher.decrypt(r["identifiers"])).get(body.method)==value]}

@app.post("/api/items/{item}/details")
def phone_details(item: str, body: PhoneDetails, req: Request):
    with database() as db:
        owner = session(db,req,True)["owner"]
        values = {k:identifier(k,getattr(body,k)) for k in ("imei","tel","email")}
        revoked = db.execute("""UPDATE items SET writer=NULL WHERE id=? AND owner=? AND kind='phone'
            AND writer IS NOT NULL AND COALESCE((SELECT platform FROM item_details WHERE item=?),'')<>?""",
            (item,owner,item,body.platform)).rowcount
        result = db.execute("""INSERT INTO item_details(item,platform,identifiers)
            SELECT id,?,? FROM items WHERE id=? AND owner=? AND kind='phone'
            ON CONFLICT(item) DO UPDATE SET platform=excluded.platform,identifiers=excluded.identifiers""",
            (body.platform,cipher.encrypt(json.dumps(values).encode()),item,owner))
        if not result.rowcount:
            deny(404)
        return {"ok":True,"sourceReset":bool(revoked)}

class Fix(BaseModel):
    lat: float = Field(ge=-90,le=90)
    lon: float = Field(ge=-180,le=180)
    accuracy: float = Field(gt=0,le=100000)
    measured: float = Field(gt=0,allow_inf_nan=False)

class Landmark(BaseModel):
    note: str = Field(default="", max_length=160)
    position: Fix | None = None

@app.post("/api/items/{item}/landmark")
def landmark(item: str, body: Landmark, req: Request):
    with database() as db:
        owner = session(db,req,True)["owner"]
        note = body.note.strip()
        if not note and not body.position:
            raise HTTPException(422, "Indiquez un lieu ou ajoutez votre position.")
        data = {"source":"manual", "measured":time.time(), "note":note}
        if body.position:
            if not time.time()-86400 <= body.position.measured <= time.time()+5:
                raise HTTPException(422, "Date de mesure invalide.")
            data.update(body.position.model_dump())
        result = db.execute("UPDATE items SET fix=?,measured=? WHERE id=? AND owner=? AND kind='key-manual'",
            (cipher.encrypt(json.dumps(data).encode()), data["measured"], item, owner))
        if not result.rowcount:
            deny(404)
    return {"ok":True}

class Emitter(BaseModel):
    writer: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")

@app.post("/api/items/{item}/configure")
def configure(item: str, body: Emitter, req: Request):
    with database() as db:
        owner = session(db,req,True)["owner"]
        writer = digest(body.writer)
        row = db.execute("UPDATE items SET kind='key',writer=?,measured=NULL WHERE id=? AND owner=? AND kind='key-manual'",
            (writer,item,owner))
        if not row.rowcount and not db.execute("SELECT id FROM items WHERE id=? AND owner=? AND kind='key' AND writer=?",
                (item,owner,writer)).fetchone():
            raise HTTPException(409, "Ce trousseau a déjà changé.")
    return {"ok":True}

class Pair(BaseModel):
    claim: str = Field(min_length=1,max_length=128)

@app.post("/api/items/{item}/pair")
def pair(item: str, body: Pair, req: Request):
    with database() as db:
        owner = session(db,req,True)["owner"]
        row = db.execute("""UPDATE OR REPLACE items SET (id,owner,name,lost,fix) =
            (SELECT id,owner,name,lost,fix FROM items WHERE id=? AND owner=? AND kind='key-manual'),
            measured=NULL,claim=NULL WHERE owner IS NULL AND kind='key' AND claim=?
            AND EXISTS (SELECT 1 FROM items WHERE id=? AND owner=? AND kind='key-manual') RETURNING id""",
            (item,owner,digest(body.claim.strip()),item,owner)).fetchone()
        if not row:
            raise HTTPException(409, "Association impossible. Vérifiez le code et le trousseau.")
    return {"ok":True}

class HelpAction(BaseModel):
    action: str

@app.post("/api/items/{item}/assistance")
def manage_assistance(item: str, body: HelpAction, req: Request):
    with database() as db:
        owner=session(db,req,True)["owner"]
        obj=db.execute("SELECT name,kind,fix FROM items WHERE id=? AND owner=?", (item,owner)).fetchone()
        if not obj:
            deny(404)
        now=int(time.time())
        if body.action == "tag":
            if obj["kind"] == "phone":
                raise HTTPException(422,"Cette étiquette est réservée aux clés.")
            code=secrets.token_hex(10).upper()
            db.execute("""INSERT INTO item_assistance(item,tag_hash,tag_box) VALUES(?,?,?) ON CONFLICT(item) DO UPDATE
                SET tag_hash=excluded.tag_hash,tag_box=excluded.tag_box WHERE item_assistance.tag_hash IS NULL""",
                (item,digest(code),sealed(code)))
        elif body.action == "share":
            fix=opened(obj["fix"])
            if not fix or fix.get("lat") is None or fix.get("lon") is None:
                raise HTTPException(409,"Aucun point à partager pour cet objet.")
            token=secret()
            point={k:fix[k] for k in ("lat","lon","accuracy","measured")}
            point["source"]="manual" if fix.get("source")=="manual" else "gps"
            db.execute("""INSERT INTO item_assistance(item,share_hash,share_box,expires) VALUES(?,?,?,?)
                ON CONFLICT(item) DO UPDATE SET share_hash=excluded.share_hash,share_box=excluded.share_box,expires=excluded.expires
                WHERE item_assistance.expires IS NULL OR item_assistance.expires<=?""",
                (item,digest(token),sealed({"token":token,"name":obj["name"],"point":point}),now+3600,now))
        elif body.action == "stop-share":
            db.execute("UPDATE item_assistance SET share_hash=NULL,share_box=NULL,expires=NULL WHERE item=?",(item,))
        elif body.action == "stop-tag":
            db.execute("UPDATE item_assistance SET tag_hash=NULL,tag_box=NULL WHERE item=?",(item,))
        elif body.action != "status":
            raise HTTPException(422,"Action inconnue.")
        row=db.execute("SELECT * FROM item_assistance WHERE item=?",(item,)).fetchone()
        share=opened(row["share_box"]) if row and (row["expires"] or 0)>now else None
        return {"code":opened(row["tag_box"]) if row else None,"token":share["token"] if share else None,"expires":row["expires"] if share else None}

class ReadPoint(BaseModel):
    token: str = Field(min_length=43,max_length=43)

@app.post("/api/help/read")
def read_shared_point(body: ReadPoint):
    with database() as db:
        row=db.execute("SELECT share_box,expires FROM item_assistance WHERE share_hash=? AND expires>?",(digest(body.token),time.time())).fetchone()
        if not row:
            raise HTTPException(404,"Partage expiré ou arrêté.")
        data=opened(row["share_box"])
        return {"name":data["name"],"point":data["point"],"expires":row["expires"]}

class FoundKeys(BaseModel):
    code: str = Field(max_length=32)
    note: str = Field(max_length=160)
    point: Fix | None = None

@app.post("/api/help/report")
def report_keys(body: FoundKeys):
    code=re.sub(r"[ -]","",body.code).upper()
    if not re.fullmatch(r"[0-9A-F]{20}",code):
        raise HTTPException(422,"Vérifiez le code de l’étiquette.")
    note=body.note.strip()
    if not note and not body.point:
        raise HTTPException(422,"Indiquez un lieu ou ajoutez votre position.")
    now=int(time.time())
    if body.point and not now-86400 <= body.point.measured <= now+5:
        raise HTTPException(422,"Date de mesure invalide.")
    with database() as db:
        data={"at":now,"note":note,"point":body.point.model_dump() if body.point else None}
        changed=db.execute("""UPDATE item_assistance SET report=?,received=? WHERE tag_hash=?
            AND (received IS NULL OR received<=?)""",(sealed(data),now,digest(code),now-60)).rowcount
        if not changed:
            raise HTTPException(409,"Vérifiez le code ou attendez une minute après le dernier signalement.")
        return {"ok":True}

@app.post("/api/items/{item}/{action}")
def update(item: str, action: str, req: Request):
    with database() as db:
        s = session(db,req,True)
        if action == "remove":
            row = db.execute("DELETE FROM items WHERE owner=? AND id=?", (s["owner"],item))
        elif action in ("lost","found"):
            row = db.execute("UPDATE items SET lost=? WHERE owner=? AND id=?", (action=="lost",s["owner"],item))
        else:
            deny(404)
        if not row.rowcount:
            deny(404)
    return {"ok":True}

@app.post("/api/fix")
def fix(body: Fix, req: Request):
    auth = req.headers.get("authorization","")
    if not auth.startswith("Bearer "):
        deny()
    now = time.time()
    if not now-86400 <= body.measured <= now+5:
        raise HTTPException(422,"Horodatage hors limites")
    with database() as db:
        row = db.execute("SELECT id, measured FROM items WHERE owner IS NOT NULL AND writer=?",(digest(auth[7:]),)).fetchone()
        if not row:
            deny()
        if row["measured"] is None or body.measured > row["measured"]:
            db.execute("UPDATE items SET fix=?, measured=? WHERE id=?",
                (cipher.encrypt(body.model_dump_json().encode()),body.measured,row["id"]))
    return {"ok":True}

app.mount("/", StaticFiles(directory=ROOT/"static",html=True))
if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action",choices=["provision"])
    parser.parse_args()
    claim, writer = secret(), secret()
    with database() as db:
        db.execute("INSERT INTO items(id,kind,claim,writer) VALUES(?,?,?,?)",(secret(),"key",digest(claim),digest(writer)))
    print("Code propriétaire à remettre sous scellé :",claim)
    print("Secret de transmission à installer dans la balise :",writer)
