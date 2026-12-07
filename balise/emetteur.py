"""Émetteur pour une balise Linux avec gpsd et une connexion Internet."""
import datetime
import json
import math
import os
import socket
import time

import httpx
from urllib.parse import urlsplit

def observation(msg):
    if not isinstance(msg, dict) or msg.get("class") != "TPV":
        return None
    try:
        if msg.get("mode",0) < 2:
            return None
        lat, lon = msg["lat"], msg["lon"]
        accuracy = msg.get("eph")
        if accuracy is None:
            accuracy = math.hypot(msg["epx"], msg["epy"])
        if not all(math.isfinite(v) for v in (lat,lon,accuracy)) or abs(lat)>90 or abs(lon)>180 or not 0<accuracy<=100000:
            return None
        t = datetime.datetime.fromisoformat(msg["time"].replace("Z","+00:00"))
        if t.tzinfo is None:
            return None
        return dict(lat=lat,lon=lon,accuracy=accuracy,measured=t.timestamp())
    except (AttributeError,KeyError,OverflowError,ValueError,TypeError):
        return None

def send(client, origin, token, site_access, fix):
    headers = {"Authorization":"Bearer "+token, "Origin":origin}
    if site_access:
        headers["OAI-Sites-Authorization"] = "Bearer " + site_access
    response = client.post(origin+"/api/fix",json=fix,headers=headers)
    response.raise_for_status()
    if response.headers.get("Content-Type","").split(";")[0] != "application/json" or response.json().get("ok") is not True:
        raise ValueError("La passerelle n’a pas confirmé la transmission.")

def run():
    origin=os.environ["SECURITE_ORIGIN"].rstrip("/")
    parts = urlsplit(origin)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.path or parts.query or parts.fragment:
        raise ValueError("HTTPS requis")
    token=os.environ["SECURITE_WRITER"]
    site_access = os.environ.get("SECURITE_SITE_ACCESS")
    if site_access and not parts.hostname.endswith(".chatgpt.site"):
        raise ValueError("L’accès machine doit être envoyé au site privé Sécurité.")
    cf_id = os.environ.get("CF_ACCESS_CLIENT_ID")
    cf_secret = os.environ.get("CF_ACCESS_CLIENT_SECRET")
    if bool(cf_id) != bool(cf_secret):
        raise ValueError("Les deux paramètres du jeton de service Cloudflare sont requis.")
    if cf_id and (site_access or not parts.hostname.endswith(".workers.dev")):
        raise ValueError("Utilisez le domaine workers.dev du pilote pour ce jeton de service.")
    gateway = {"CF-Access-Client-Id":cf_id,"CF-Access-Client-Secret":cf_secret} if cf_id else {}
    client=httpx.Client(follow_redirects=False,timeout=10,headers=gateway)
    last=0
    while True:
        try:
            with socket.create_connection(("127.0.0.1",2947),timeout=30) as conn:
                conn.sendall(b'?WATCH={"enable":true,"json":true};\n')
                with conn.makefile() as stream:
                    for line in stream:
                        fix=observation(json.loads(line))
                        if not fix or time.monotonic()-last < 10:
                            continue
                        send(client,origin,token,site_access,fix)
                        last=time.monotonic()
        except httpx.HTTPStatusError as err:
            if 300 <= err.response.status_code < 400:
                raise SystemExit("La passerelle requiert une connexion autorisée au site.")
            if err.response.status_code in (401,403):
                raise SystemExit("Balise non associée ou révoquée.")
        except (httpx.RequestError,OSError,ValueError):
            pass
        time.sleep(5)

if __name__=="__main__":
    run()
