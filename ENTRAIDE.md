# Entraide pour les objets retrouvés

Dans la fiche d’un trousseau, ouvrir **Étiquette de signalement**, créer l’étiquette puis l’imprimer. La personne qui la trouve peut scanner le QR ou saisir le code depuis **J’ai une étiquette ou un lien partagé**. Elle écrit le lieu ou choisit d’ajouter un point GPS, puis confirme l’envoi. Sur le pilote Cloudflare, le visiteur vérifie son adresse auprès de Cloudflare Access si sa session le demande. Il peut aider sans créer de compte Sécurité.

Le propriétaire voit le dernier signalement humain sur la fiche, séparément de son repère personnel et des mesures de la balise. Désactiver l’étiquette invalide son code. L’exemple Arduino dans `balise/tag_esp32` peut annoncer le même code en Bluetooth à proximité. L’utilisation de l’étiquette imprimée est indépendante du matériel.

Depuis une fiche contenant des coordonnées, **Partager ce point avec un proche** crée un lien de lecture valable une heure. Il contient le nom de l’objet, les coordonnées, la précision et la date de la mesure au moment du partage. Les futures positions, les identifiants et les notes restent dans l’espace du propriétaire. **Arrêter le partage** révoque le lien. Le destinataire qui l’a déjà ouvert perd l’affichage lors du contrôle suivant, dans les quinze secondes si son navigateur est actif. Il peut conserver une copie du point qu’il a déjà vu.
