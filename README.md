# Sécurité

Application web mobile en français pour associer des objets personnels et retrouver leur dernière position. Le serveur conserve une seule observation par objet. L’écran indique la date et la précision, y compris si le signal est ancien.

## Essai sur ordinateur

Python 3.12, puis `pip install -r requirements.txt` et `uvicorn app:app --port 8000`. Ouvrir http://localhost:8000 dans un navigateur avec authentificateur WebAuthn. Pour un iPhone, déployer d’abord sur une origine HTTPS stable.

1. Choisir **Créer mon compte** et renseigner un identifiant et un mot de passe d’au moins 12 caractères. L’espace peut rester vide. La clé d’accès est facultative et peut être ajoutée dans **Mes objets → Sécurité du compte**. Pour revenir, choisir **J’ai déjà un compte**. Les anciens comptes avec clé d’accès utilisent **Utiliser ma clé d’accès**.
2. Choisir **Associer un objet**, puis **Ce téléphone**. Toucher **Transmettre ma position** et autoriser le GPS. Garder la page ouverte. La transmission et la session propriétaire se terminent au verrouillage de l’espace (au plus 30 minutes). Un navigateur mobile peut suspendre la page plus tôt. Le bouton **Arrêter le GPS** coupe la transmission immédiatement.
3. Depuis un appareil emprunté, choisir **J’ai déjà un compte**, cocher la case **Appareil emprunté** puis utiliser ses identifiants ou sa clé d’accès. La consultation dure cinq minutes, même en cas d’activité. **Verrouiller** ferme l’espace immédiatement. Le dernier point, sa date et sa précision se consultent dans la page. Afficher les rues charge une carte OpenStreetMap intégrée et communique le point à ce fournisseur.
4. **Déclarer perdu** signale l’objet dans le tableau de bord. Un nouveau signal déclenche une alerte dans la page ouverte, vérifiée toutes les cinq secondes. Une alerte en arrière-plan, une notification SMS et la détection automatique d’une séparation nécessitent un développement supplémentaire.

## Trousseau physique

Le prototype de référence utilise un petit ordinateur Linux, un récepteur GNSS compatible gpsd, une batterie et un accès Internet (par exemple un modem cellulaire). Les dimensions, l’autonomie, le boîtier, la couverture et le coût au Cameroun restent à mesurer. Un trousseau ordinaire doit être équipé.

Sur le serveur, avec le même DATA_DIR, exécuter `python app.py provision` en privé. Installer le secret de transmission sur la balise. Remettre séparément le code à usage unique au propriétaire. Dans l’application choisir **Trousseau avec balise** et saisir ce code. Une transaction en base assure l’association exclusive. Le secret d’émission donne uniquement le droit d’écrire des mesures pour cet objet.

Installer httpx depuis requirements.txt et configurer gpsd sur la balise avec le récepteur local, définir SECURITE_ORIGIN (origine HTTPS du service) et SECURITE_WRITER (secret de cette balise), puis lancer `python3 balise/emetteur.py`. Le programme transmet les mesures avec date et incertitude horizontale. En cas de coupure, il reprend les transmissions lors des mesures suivantes. Aucun trajet n’est mis en file d’attente. Pour une utilisation autonome, configurer le démarrage du service avec le système de la balise et protéger l’accès au secret.

## Exploitation

Le Dockerfile exécute le service comme utilisateur non privilégié. Monter un volume persistant sur /data et définir ORIGIN sur l’URL publique exacte. Placer un reverse proxy HTTPS devant le service, limiter le débit des requêtes publiques et leur taille. Pour un pilote privé, limiter aussi l’accès aux inscriptions au niveau du proxy. L’origine et le domaine sont liés aux clés d’accès. Tester une sauvegarde cohérente de la base SQLite et de positions.key, protéger la copie et contrôler sa restauration sur la même origine. Le serveur peut déchiffrer les positions. Seules les coordonnées sont chiffrées au niveau applicatif, les noms d’objets et horodatages restent accessibles à l’opérateur.

La vérification de l’utilisateur est obligatoire pour WebAuthn. Le système peut proposer Face ID, une empreinte ou son code de déverrouillage. Le service ne collecte aucune empreinte. Le mode emprunté s’applique à la session créée. Un identifiant IMEI, une SIM ou un e-mail ne donne aucun accès aux coordonnées. **Retirer** efface l’association et la dernière position du serveur actif et révoque le secret de transmission. Prévoir une politique de rotation des sauvegardes pour gérer les copies plus anciennes.

## Validation

Installer Playwright pour Python et Chromium. Exécuter `CHROMIUM=/chemin/vers/chrome python tests/parcours.py`. Les essais lancent un serveur local, deux comptes virtuels et des mesures synthétiques. Vérifier sur matériel réel Safari iOS, les clés d’accès synchronisées, le parcours depuis un autre téléphone, la reprise après perte de réseau, le consentement GPS, le comportement écran verrouillé et la balise dans le boîtier final. Une mesure terrain de l’impact sur les pertes nécessite un pilote et des observations avant et après déploiement.

## Pilote HTTPS


Le dossier hebergement contient le serveur de cette version, ses migrations D1 et les fichiers de construction. Il utilise les écrans dans static. Les données de la version hébergée sont indépendantes du serveur Python local.

### Utilisation sans balise

Dans **Associer un objet**, **Trousseau sans balise** accepte un lieu écrit et une position facultative du téléphone au moment de déposer les clés. La fiche affiche ce repère et sa date. **Associer une balise** permet ensuite d’utiliser un code de balise ou de configurer son propre émetteur GNSS. Le premier signal de la balise remplace le repère. Voir les instructions du pilote dans hebergement/README.md pour la passerelle du site privé.


## Moyens de récupération

Après connexion, l’assistant demande « Qu’avez-vous égaré ? ». Le texte ou la dictée oriente vers les téléphones ou les clés avec un petit classifieur français exécuté sur l’appareil. Les deux boutons sont toujours disponibles. La recherche par IMEI, numéro et e-mail compare les identifiants renseignés aux seules fiches du compte. Une position exige une mesure du téléphone ou de la balise. Les brouillons de contact se préparent et se copient dans la page. Pour les clés, le repère manuel, le QR et la balise compatible sont accessibles depuis la catégorie Clés.

## Cartographie et sources GPS

Chaque client associe ses appareils à son propre espace. **Un autre téléphone** crée une fiche à distance. Pour activer sa transmission, ouvrir la même fiche sur le téléphone concerné et choisir **Associer cet appareil à cette fiche**. Toute nouvelle association remplace l’ancien émetteur de cette fiche.

La carte affiche le dernier point daté, sa précision et, à la demande, la distance depuis la position du visiteur. Pendant la consultation, la fenêtre affiche jusqu’à douze observations successives en mémoire. Elle se vide à la fermeture. OpenStreetMap reçoit le point seulement si le visiteur affiche les rues. Pour activer la vue satellite et les itinéraires piétons Google, configurer une clé de navigateur dédiée dans `GOOGLE_MAPS_EMBED_KEY` sur le serveur ou le Worker, restreinte à l’API Maps Embed et aux origines HTTPS de l’application. Le visiteur déclenche lui-même le partage des coordonnées avec le service choisi.

Le code original est distribué sous licence MIT. Le générateur de QR Code conserve les mentions de son auteur. Les dépendances conservent leurs licences respectives.
