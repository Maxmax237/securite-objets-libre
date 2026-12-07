"""Parcours autonome avec serveur et authentificateurs virtuels Chromium."""
import os
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parents[1]
url="http://localhost:18764"
with tempfile.TemporaryDirectory() as tmp:
    env=dict(os.environ, DATA_DIR=tmp, ORIGIN=url)
    server=subprocess.Popen(["python","-m","uvicorn","app:app","--port","18764"],cwd=root,env=env,stdout=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(url,timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.getenv("CHROMIUM","/usr/bin/chromium"),args=["--no-sandbox"])
            def device(check_cancel=False):
                ctx=browser.new_context(user_agent=p.devices["iPhone 13"]["user_agent"],viewport={"width":390,"height":844},geolocation={"latitude":4.05,"longitude":9.7,"accuracy":15},permissions=["geolocation"])
                page=ctx.new_page()
                cdp=ctx.new_cdp_session(page)
                cdp.send("WebAuthn.enable")
                cdp.send("WebAuthn.addVirtualAuthenticator",{"options":{"protocol":"ctap2","transport":"internal","hasResidentKey":True,"hasUserVerification":True,"isUserVerified":True}})
                if check_cancel:
                    page.add_init_script("""{
                      const create = navigator.credentials.create.bind(navigator.credentials);
                      let cancelNext = true;
                      navigator.credentials.create = options => {
                        if (!navigator.userActivation.isActive) throw Error('Geste utilisateur manquant');
                        if (cancelNext) {
                          cancelNext = false;
                          throw new DOMException('Annulation simulée', 'NotAllowedError');
                        }
                        return create(options);
                      };
                    }""")
                page.goto(url)
                page.locator("#join").click()
                expect(page.locator("#borrowed")).to_be_hidden()
                page.locator("#username").fill("pilote-a" if check_cancel else "pilote-b")
                page.locator("#password").fill("Essai-local-uniquement-2026")
                page.locator("#confirmation").fill("Essai-local-uniquement-2026")
                page.locator("#submitAccount").click()
                expect(page.locator("#authStatus")).to_contain_text("Compte créé")
                page.locator("#password").fill("Essai-local-uniquement-2026")
                page.locator("#submitAccount").click()
                expect(page.get_by_role("heading",name="Qu’avez-vous égaré ?")).to_be_visible()
                page.locator("#toItems").click()
                expect(page.locator("#desk")).to_be_visible()
                assert page.request.get(url+"/api/items").json()["items"] == []
                if check_cancel:
                    # Return to the same account before enrolling a passkey or associating an object.
                    page.locator("#logout").click()
                    page.locator("#login").click()
                    page.locator("#username").fill("pilote-a")
                    page.locator("#password").fill("Essai-local-uniquement-2026")
                    page.locator("#borrowed").uncheck()
                    page.locator("#submitAccount").click()
                    page.locator("#toItems").click()
                    expect(page.locator("#new")).to_be_visible()
                    page.locator("#accountSettings summary").click()
                    page.locator("#attach").click()
                    page.get_by_role("button", name="Enregistrer", exact=True).click()
                    expect(page.locator("#keyMessage")).to_contain_text("Enregistrement annulé")
                    page.locator("#cancelKey").click()
                    expect(page.locator("#desk")).to_be_visible()
                    page.locator("#attach").click()
                    page.get_by_role("button", name="Enregistrer", exact=True).click()
                    expect(page.locator("#keyInfo")).to_contain_text("est enregistrée")
                return page
            a=device(check_cancel=True)
            a.locator("#new").click()
            a.locator("#name").fill("Mon iPhone")
            a.locator("#add .primary").click()
            a.route("**/api/fix", lambda route: route.abort("internetdisconnected"))
            a.get_by_text("Transmettre ma position").click()
            expect(a.locator("#signal")).to_contain_text("Position en attente")
            a.unroute("**/api/fix")
            a.evaluate("window.dispatchEvent(new Event('online'))")
            a.get_by_role("button",name="Voir le point sur cette page").click()
            expect(a.locator("#mapCoords")).to_contain_text("4.05000")
            assert a.url == url+"/" and len(a.context.pages)==1
            a.locator("#closeMap").click()
            a.get_by_text("Déclarer perdu").click()
            expect(a.get_by_text("Déclaré perdu",exact=True)).to_be_visible()
            a.locator("#new").click()
            a.locator("#kind").select_option("key-manual")
            a.locator("#name").fill("Clés sans balise")
            a.locator("#add .primary").click()
            a.get_by_role("button",name="Enregistrer un lieu").click()
            a.locator("#placeNote").fill("Sur la table")
            a.locator("#locateHere").click()
            a.context.set_geolocation({"latitude":4.051,"longitude":9.701,"accuracy":12})
            expect(a.locator("#placeInfo")).to_contain_text("Position prête")
            a.locator("#saveEdit").click()
            expect(a.get_by_text("Sur la table",exact=True)).to_be_visible()
            viewer=browser.new_context()
            reader=viewer.new_page()
            reader.goto(url)
            reader.locator("#login").click()
            reader.locator("#username").fill("pilote-a")
            reader.locator("#password").fill("Essai-local-uniquement-2026")
            reader.locator("#borrowed").check()
            reader.locator("#submitAccount").click()
            reader.locator("#toItems").click()
            expect(reader.get_by_text("Sur la table",exact=True)).to_be_visible()
            expect(reader.get_by_role("button",name="Voir le point sur cette page")).to_have_count(2)
            expect(reader.get_by_role("button",name="Enregistrer un lieu")).to_have_count(0)
            viewer.close()
            pair=subprocess.check_output(["python","app.py","provision"],cwd=root,env=env,text=True).splitlines()
            claim,writer=[line.split()[-1] for line in pair]
            a.locator("#new").click()
            a.locator("#kind").select_option("key")
            a.locator("#name").fill("Clés maison")
            a.locator("#claim").fill(claim)
            a.locator("#add .primary").click()
            expect(a.get_by_role("heading",name="Clés maison")).to_be_visible()
            key=next(i for i in a.request.get(url+"/api/items").json()["items"] if i["kind"]=="key")
            fix={"lat":4.1,"lon":9.8,"measured":time.time(),"accuracy":8}
            headers={"Authorization":"Bearer "+writer}
            assert a.request.post(url+"/api/fix",data=fix,headers=headers).ok
            assert a.request.post(url+"/api/fix",data=dict(fix,lat=2,measured=fix["measured"]-10),headers=headers).ok
            b=device()
            assert b.request.get(url+"/api/items").json()["items"]==[]
            def post(page,path,body):
                return page.request.post(url+path,data=body,headers={"Origin":url})
            assert post(b,"/api/items",{"name":"Copie","claim":claim}).status==409
            assert post(b,"/api/items/"+key["id"]+"/remove",{}).status==404
            a.locator("#logout").click()
            expect(a.locator("#status")).to_have_text("Espace verrouillé.")
            a.locator("#login").click()
            a.locator("#borrowed").check()
            a.get_by_role("button", name="Utiliser ma clé d’accès").click()
            a.get_by_role("button", name="Confirmer la connexion").click()
            expect(a.locator("#desk")).to_be_visible()
            expect(a.locator("#new")).to_be_hidden()
            data=a.request.get(url+"/api/items").json()
            assert data["borrowed"] and 0<data["remaining"]<=300
            assert next(i for i in data["items"] if i["kind"]=="key")["fix"]["lat"]==4.1
            assert post(a,"/api/items",{"name":"Intrus"}).status==403
            import sqlite3
            with sqlite3.connect(Path(tmp)/"securite.db") as db:
                db.execute("UPDATE sessions SET expires=0 WHERE guest=1")
            expect(a.locator("#desk")).to_be_hidden(timeout=12000)
            assert a.request.get(url+"/api/items").status==401
            a.locator("#login").click()
            a.locator("#borrowed").uncheck()
            a.get_by_role("button", name="Utiliser ma clé d’accès").click()
            a.get_by_role("button", name="Confirmer la connexion").click()
            a.locator("#toItems").click()
            expect(a.locator("#new")).to_be_visible()
            expect(a.get_by_role("heading",name="Mon iPhone")).to_be_visible()
            browser.close()
            print("OK — création, GPS, mode perdu, balise exclusive, isolation, signal ancien, session empruntée, expiration.")
    finally:
        server.terminate()
        server.wait()
