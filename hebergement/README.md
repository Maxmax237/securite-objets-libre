# Sécurité sur HTTPS

Le pilote privé utilise l’identité autorisée à l’entrée du site. Dans l’application, choisissez **Créer mon compte**, indiquez votre nom et confirmez un mot de passe d’au moins 12 caractères. Choisissez ensuite **Me connecter**. L’inscription sous la même identité conserve les objets existants. L’écran de recherche propose téléphone ou clés. Sur un appareil emprunté, cochez la consultation de cinq minutes.

Une clé d’accès peut être ajoutée ultérieurement dans **Mes objets → Sécurité du compte**. Les espaces précédemment créés avec une clé d’accès restent accessibles en choisissant **J’ai déjà un compte → Utiliser ma clé d’accès**. Les anciens espaces ne sont pas rattachés automatiquement à un autre mode de connexion.

Dans **Associer un objet**, sélectionner **Ce téléphone** pour transmettre une position avec accord du propriétaire pendant que la page est ouverte. Choisir **Trousseau avec balise** lorsqu’une balise compatible et son code d’association sont disponibles.

Le Worker sert les écrans du dossier static et l’API. Les données persistent dans D1. Les coordonnées sont chiffrées en AES-GCM avec le secret POSITION_KEY, soit 32 octets codés en base64. Conserver ce secret lors des redéploiements. La version pilote privée demande aussi l’accès du propriétaire du site. L’essai d’une balise autonome nécessite un accès machine compatible et son provisionnement dans la base hébergée.

Les migrations sont dans drizzle. Installer avec npm ci, puis exécuter npm run build, npm run validate et node scripts/check-accounts.mjs. Le serveur Python, le client de la balise et le test du parcours autonome se trouvent dans le dépôt GitHub Sécurité.

## Retrouver un téléphone ou un trousseau

Le téléphone conserve en mémoire la mesure en attente pendant une coupure et réessaie tant que la transmission est active dans la page ouverte. La carte affiche la dernière mesure reçue, son heure et sa précision. Les résultats et le plan restent dans la page. Le plan des rues se charge à la demande via OpenStreetMap.

Choisir **Trousseau sans balise** pour mémoriser un lieu écrit et éventuellement la position du téléphone au moment de déposer les clés. Depuis cette fiche, **Associer une balise** conserve le repère jusqu’au premier signal. Une balise préconfigurée utilise son code propriétaire. Pour un récepteur GNSS personnel avec gpsd, choisir **Configurer ma propre balise GPS programmable**, copier le secret puis confirmer. Sur une passerelle privée de confiance, configurer SECURITE_ORIGIN, SECURITE_WRITER et, pour ce site privé, SECURITE_SITE_ACCESS (accès machine Sites du propriétaire). Conserver l’accès machine sur la passerelle administrée. Le client balise/emetteur.py du dépôt vérifie l’accusé de réception et refuse les redirections. Un AirTag jumelé se retrouve dans l’app Localiser d’Apple.

## Récupération et étiquette de retour

L’aide Téléphone recherche les identifiants enregistrés dans les fiches de ce compte et prépare un brouillon de demande par e-mail ou SMS. La réponse passe par la messagerie de l’utilisateur. Le site ne mémorise pas les coordonnées de contact saisies dans cette aide. Dans Trousseau, le QR est produit sur l’appareil et encode uniquement le numéro de rappel visible sur l’étiquette. La distance au dernier point GPS est calculée sur l’appareil à la demande, avec indication de l’incertitude.

## Hébergement indépendant sur Cloudflare Workers Free

Utiliser un Worker et une base D1 dédiés à Sécurité. Le point d’entrée worker/cloudflare.js exige Cloudflare Access sur chaque requête. Le Worker associe l’espace à l’identité vérifiée par Cloudflare. Un nouveau domaine a ses propres comptes, clés d’accès et objets. Le pilote existant garde sa base et ses clés.

Dans le dossier de ce fichier, installer les dépendances avec `npm ci` et exécuter `npm test`. Dans Workers & Pages, connecter le dépôt du projet et choisir ce dossier comme racine. Utiliser `npm test` pour la construction et `npx wrangler deploy && npx wrangler d1 migrations apply securite-objets --remote` pour le déploiement. Wrangler crée la base dédiée à la première publication. Choisir le plan Workers Free. Définir POSITION_KEY comme secret d’exécution (32 octets aléatoires en base64) avant les premiers essais. Conserver sa valeur privée pour préserver l’accès aux données lors des mises à jour. Activer Access pour le Worker et limiter les adresses autorisées aux utilisateurs du pilote. Les données restent inaccessibles tant que l’identité ou les paramètres nécessaires manquent.

Une passerelle de balise autonome utilise sa propre politique de jeton de service Cloudflare Access et le secret d’écriture de la balise. Tester avec un compte autorisé, une seconde session et un émetteur avant d’adopter la nouvelle adresse.

Sur la passerelle de la balise, définir SECURITE_ORIGIN (adresse workers.dev du pilote), SECURITE_WRITER, CF_ACCESS_CLIENT_ID et CF_ACCESS_CLIENT_SECRET dans son environnement privé. La politique Access du jeton de service doit autoriser la transmission à /api/fix.

Consulter le [guide des signalements et du partage temporaire](../ENTRAIDE.md) pour imprimer une étiquette de trousseau et partager une position avec un proche.
