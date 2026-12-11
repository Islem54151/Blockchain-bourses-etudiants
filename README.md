# BourseChain : distribution transparente de bourses étudiantes sur Ethereum

Application décentralisée (DApp) qui gère le versement des bourses étudiantes sur Ethereum : le ministère finance, l'université sélectionne et confirme les inscriptions, l'étudiant reçoit ses mensualités. Chaque dinar déposé ou versé est traçable par tous.

**Technologies :** Solidity 0.8.20, Hardhat, ethers.js v6, React 18 + Vite, MetaMask.

## Problématique

Dans un système classique, l'attribution et le versement des bourses passent par plusieurs administrations et des bases de données internes : retards de paiement, erreurs, bourses versées à des étudiants qui ne sont plus inscrits, et aucun moyen pour un étudiant ou un donateur de vérifier où va l'argent.

BourseChain inscrit les règles de versement dans un smart contract :
- une bourse n'est approuvée que si l'argent qui la finance est déjà présent dans le fonds ;
- l'étudiant reçoit ses mensualités sans dépendre d'une validation manuelle chaque mois ;
- dès que l'université déclare un étudiant non inscrit, ses versements s'arrêtent ;
- chaque opération est publique et vérifiable.

## Acteurs

| Acteur | Peut faire |
|---|---|
| **Ministère / fondation** (déployeur) | Approuver ou refuser une bourse (montant mensuel et durée), révoquer une bourse, retirer l'excédent **non engagé**, changer l'adresse de l'université |
| **Université** | Proposer un étudiant (nom, matricule, portefeuille), le déclarer non inscrit (suspension) ou réinscrit |
| **Étudiant boursier** | Consulter sa bourse et réclamer ses mensualités acquises |
| **Tout le monde** | Alimenter le fonds (don), consulter le registre des boursiers et le journal d'audit |

## Cycle de vie d'une bourse

```
Proposé ──(ministère)──> Actif ──(tous les mois versés)──> Terminé
   │                      │  ▲
   │ refus                │  │ réinscription (université)
   ▼                      ▼  │
 Refusé              Suspendu
                          │
     Actif / Suspendu ──(ministère)──> Révoqué
```

## Règles garanties par le contrat

- **Fonds garantis :** à l'approbation, le contrat vérifie que les fonds disponibles couvrent la totalité de la bourse (`mensualité × durée`). Ce montant est **engagé** et le ministère ne peut pas le retirer.
- **Versement mensuel :** une mensualité est acquise à la fin de chaque période (`paymentInterval`). L'étudiant réclame lui-même ses mensualités (modèle *pull*) : pas de boucle sur tous les étudiants, pas de risque de blocage.
- **Suspension automatique :** un étudiant déclaré non inscrit ne peut plus rien réclamer et n'acquiert plus de mensualités. Les mois déjà acquis sont conservés et versés après réinscription.
- **Anti-fraude :** un matricule ne peut être lié qu'à un seul portefeuille. Le ministère et l'université ne peuvent pas être boursiers.
- **Révocation :** les mensualités non versées sont annulées et le montant redevient disponible.
- **Sécurité :** contrôle d'accès par rôle (`onlyMinistry`, `onlyUniversity`), pattern Checks-Effects-Interactions et verrou anti-réentrance sur les transferts d'ETH.

## Structure

```
contracts/ScholarshipFund.sol   Smart contract
test/ScholarshipFund.test.js    21 tests unitaires
scripts/deploy.js               Déploiement + données de démonstration
frontend/src/App.jsx            Interface React (un espace par rôle)
start-all.ps1                   Lancement complet en une commande
```

## Installation

```powershell
npm install
npm --prefix frontend install
npx hardhat test
```

## Lancement

```powershell
.\start-all.ps1
```

Ou manuellement, dans trois terminaux :

```powershell
npm run chain          # blockchain locale sur http://127.0.0.1:8545
npm run deploy:local   # déploiement + données de démonstration
npm run frontend       # interface sur http://localhost:5173
```

En démonstration, **1 mois de bourse = 60 secondes** (modifiable avec la variable `PAYMENT_INTERVAL`, en secondes, avant `npm run deploy:local`). La blockchain locale produit un bloc toutes les 5 secondes pour que l'interface affiche les mensualités acquises en direct.

## Données de démonstration

Le script de déploiement :
- alimente le fonds avec 60 ETH (ministère) et 20 ETH (fondation) ;
- fait proposer 3 étudiants par l'université ;
- fait approuver 2 bourses par le ministère (Amine : 1 ETH/mois, Sarra : 1,5 ETH/mois, 10 mois chacune) ;
- laisse la proposition de Youssef en attente, pour la démonstration de l'espace ministère.

## Configuration de MetaMask

1. Ajouter un réseau manuellement : nom `Hardhat Localhost`, RPC `http://127.0.0.1:8545`, Chain ID `31337`, symbole `ETH`.
2. Importer les comptes de test (clés de test Hardhat connues de tous, **à ne jamais utiliser sur un vrai réseau**) :

| Rôle | Adresse | Clé privée |
|---|---|---|
| Ministère | `0xf39F…2266` | `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80` |
| Université | `0x7099…79C8` | `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d` |
| Amine (boursier) | `0x3C44…93BC` | `0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a` |
| Sarra (boursière) | `0x90F7…b906` | `0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6` |
| Youssef (en attente) | `0x15d3…6A65` | `0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a` |

Après un redémarrage de la blockchain, si une transaction reste bloquée : MetaMask → Paramètres → Avancé → **Effacer les données d'activité**.

## Scénario de démonstration

1. **Étudiant (Amine)** : attendre une minute, cliquer sur « Recevoir 1 mensualité(s) » : le solde augmente de 1 ETH, le versement apparaît dans le journal.
2. **Université** : déclarer Amine non inscrit → sa bourse passe en « Suspendu ».
3. **Étudiant (Amine)** : le bouton de réclamation disparaît, un message explique la suspension.
4. **Ministère** : approuver la proposition de Youssef, puis essayer de retirer plus que le montant « Disponible » → refusé par le contrat.
5. **Université** : confirmer la réinscription d'Amine → les versements reprennent.

## Limites et pistes d'amélioration

- Les montants sont en ETH. En production, on utiliserait un jeton stable (stablecoin) indexé sur le dinar pour éviter la volatilité.
- Les noms et matricules sont publics sur la chaîne. En production, on ne stockerait qu'une empreinte (hash) de ces données personnelles.
- L'inscription est déclarée par une seule université. On pourrait accepter plusieurs universités, ou utiliser un oracle relié au système d'information de l'université.
