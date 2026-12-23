# Hub

PWA perso : emploi du temps (importé de myefrei) + to-do synchronisée. Site statique,
hébergé sur GitHub Pages. Installable sur téléphone et navigateur.

## Comment ça marche

- **Emploi du temps** : un robot GitHub Actions (`.github/workflows/planning.yml`) récupère le
  flux ICS myefrei toutes les ~3 h via `scripts/fetch-planning.mjs`, le transforme en
  `planning.json` et le commit. L'app lit ce fichier (même origine, pas de problème de CORS).
  Le flux n'autorise pas le CORS, d'où la récupération côté serveur.
- **To-do** : synchronisée entre appareils via Supabase (auth lien magique + table `todos` + RLS).
- **PWA** : `manifest.json` + `sw.js` (hors-ligne pour la dernière vue, installable).

## Mise en place

### 1. Planning (robot)
Dans le dépôt GitHub : **Settings → Secrets and variables → Actions → New secret**
- Nom : `MYEFREI_ICS_URL`
- Valeur : l'URL `https://www.myefrei.fr/api/public/student/planning/…` (version `https`, pas `webcal`)

Puis **Actions → Mise à jour du planning → Run workflow** pour un premier remplissage.

Test local :
```bash
MYEFREI_ICS_URL="https://www.myefrei.fr/api/public/student/planning/…" node scripts/fetch-planning.mjs
```

### 2. To-do (Supabase)
1. Crée un projet gratuit sur supabase.com.
2. Crée la table et la sécurité (SQL fourni séparément).
3. Renseigne `SUPABASE_URL` et `SUPABASE_ANON_KEY` dans `config.js` (valeurs publiques, sans risque).

### 3. Hébergement
Dépôt public → **Settings → Pages → Branch: main / root**. Site : `https://<user>.github.io/hub/`.

### 4. Finances (Enable Banking)
Entrées et sorties d'argent, lues par la fonction Supabase `bank` (lecture seule). Aucune clé ni
donnée bancaire dans ce dépôt, qui est public.

1. Sur enablebanking.com, crée une application **Production** avec pour adresse de retour
   `https://<ref>.supabase.co/functions/v1/bank/callback`, puis lie tes comptes bancaires.
2. Supabase → **Edge Functions → Secrets** : `EB_PRIVATE_KEY` (contenu du `.pem`), `EB_APP_ID`
   (nom du `.pem` sans l'extension) et `FREELANCE_EMAIL` (ton e-mail de connexion au Hub).
3. `npx supabase functions deploy bank`
4. SQL Editor : lance `supabase/bank.sql`, puis `supabase/tests/bank.sql` (doit afficher `OK`).
   Pareil pour les livrets : `supabase/savings.sql`, puis `supabase/tests/savings.sql`.
5. Dans le Hub : **Finances → Connecter une banque**, en cochant les mêmes comptes qu'à l'étape 1.

4 synchros par jour au plus : 3 automatiques et 1 avec le bouton. L'accès est à renouveler tous les
90 à 180 jours selon la banque ; le Hub prévient 15 jours avant.

## Dév local
```bash
python -m http.server 8080
```
Puis ouvrir http://localhost:8080
