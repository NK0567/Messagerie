# @productive/mail

Messagerie multi-fournisseurs (SMTP, Microsoft Graph) pour les API NestJS d'Afrikedge : enregistrement
des envois, routage entre comptes, limite de débit, politique de reprise sur échec, administration,
alertes et purge des données.

## Installation

Ajouter le registre Afrikedge au `.npmrc` du projet :

```
@productive:registry=https://pkgs.dev.azure.com/Afrikedge/_packaging/productive/npm/registry/
```

Puis installer le package :

```powershell
pnpm add @productive/mail
```

## Variables d'environnement conseillées

Le package ne lit aucune variable d'environnement lui-même : c'est la fonction `useFactory` du projet
hôte qui les lit et construit les options. Ces noms sont ceux utilisés dans l'exemple de configuration
ci-dessous.

| Variable                  | Contenu                                                                                                                                                                                                                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAIL_SECRET_KEYS`        | Clés maîtresses au format `version:clé`, séparées par des virgules, par exemple `1:<clé>`. Une clé se génère avec `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Une clé différente par client et par environnement, sauvegardée avec la configuration du serveur. |
| `MAIL_ACTIVE_KEY_VERSION` | Version utilisée pour chiffrer les nouveaux secrets, par exemple `1`.                                                                                                                                                                                                                              |
| `MAIL_ENVIRONMENT`        | `production` ou toute autre valeur (traitée comme `non-production`).                                                                                                                                                                                                                               |
| `MAIL_REDIRECT_TO`        | Adresses de redirection hors production, séparées par des virgules. Obligatoire et non vide quand `MAIL_ENVIRONMENT` n'est pas `production`.                                                                                                                                                       |
| `MAIL_ATTACHMENTS_DIR`    | Dossier racine utilisé par `DiskAttachmentStorage` pour stocker les pièces jointes sur disque.                                                                                                                                                                                                     |
| `MAIL_WORKER_ENABLED`     | `false` pour désactiver l'envoi sur une instance qui ne doit pas traiter la file (par exemple une instance web pure). Par défaut activé.                                                                                                                                                           |

## Configuration

```ts
import { DiskAttachmentStorage, MailModule } from '@productive/mail';

function parseSecretKeys(value: string): Record<number, string> {
  const result: Record<number, string> = {};
  for (const pair of value.split(',')) {
    const [version, key] = pair.split(':');
    result[Number(version)] = key;
  }
  return result;
}

function splitList(value: string | undefined): string[] | undefined {
  return value ? value.split(',').map((item) => item.trim()) : undefined;
}

MailModule.forRootAsync({
  imports: [DatabaseModule, ConfigModule],
  inject: [DatabaseService, ConfigService, NotificationService],
  useFactory: (
    db: DatabaseService,
    config: ConfigService,
    notifications: NotificationService,
  ) => ({
    getPool: () => db.getPool(),
    storage: new DiskAttachmentStorage(
      config.getOrThrow<string>('MAIL_ATTACHMENTS_DIR'),
    ),
    onAlert: (alert) => notifications.notifyAdmins(alert.type, alert.message),
    secretKeys: parseSecretKeys(config.getOrThrow<string>('MAIL_SECRET_KEYS')),
    activeSecretKeyVersion: Number(
      config.getOrThrow<string>('MAIL_ACTIVE_KEY_VERSION'),
    ),
    environment:
      config.get('MAIL_ENVIRONMENT') === 'production'
        ? 'production'
        : 'non-production',
    redirectAllTo: splitList(config.get<string>('MAIL_REDIRECT_TO')),
    worker: { enabled: config.get('MAIL_WORKER_ENABLED') !== 'false' },
  }),
});
```

Penser à appeler `app.enableShutdownHooks()` dans `main.ts` pour que le traitement de fond, les
vérifications d'alertes et la purge des données s'arrêtent proprement à l'arrêt de l'application.

## Démarrage rapide : créer un compte d'envoi et envoyer un message

Avant le premier envoi, il faut un compte d'envoi (SMTP ou Microsoft Graph), testé une fois puis activé.

### 1. Créer le compte

Exemple SMTP :

```ts
const account = await mailAdminService.createAccount(
  {
    code: 'smtp-principal',
    name: 'Compte SMTP principal',
    providerType: 'SMTP',
    settings: {
      host: 'smtp.example.com',
      port: 587,
      security: 'STARTTLS', // 'TLS' | 'STARTTLS' | 'NONE'
      authType: 'LOGIN', // 'LOGIN' | 'NONE'
      username: 'envoi@example.com',
      rejectUnauthorized: true,
      pool: { maxConnections: 5, maxMessages: 100 },
      connectionTimeoutMs: 10_000,
    },
    fromAddress: 'envoi@example.com',
    fromName: 'Afrikedge',
    secret: process.env.SMTP_PASSWORD, // mot de passe SMTP, jamais en dur dans le code
  },
  'admin@example.com', // acteur, conservé pour l'audit
);
```

Pour un compte Microsoft Graph, `providerType: 'GRAPH'` et `settings` prend `tenantId`, `clientId`,
`mailbox`, `saveToSentItems`, `largeAttachmentThresholdKb` ; `secret` est alors le secret client de
l'application enregistrée dans Azure AD.

### 2. Tester puis activer le compte

```ts
await mailAdminService.testAccount(
  account.id,
  'destinataire-de-test@example.com',
  'admin@example.com',
);
await mailAdminService.activateAccount(
  account.id,
  { acknowledgeUntested: false },
  'admin@example.com',
);
```

`testAccount` envoie un message réel à l'adresse donnée et enregistre le résultat sur le compte.
`activateAccount` refuse un compte qui n'a jamais été testé avec succès, sauf `acknowledgeUntested: true`.
Un seul compte peut être actif à la fois : activer un compte désactive implicitement le précédent.

### 3. Envoyer un message

```ts
const result = await mailService.send({
  category: 'TRANSACTIONAL', // ou 'NOTIFICATION'
  sourceModule: 'onboarding',
  to: ['client@example.com'],
  subject: 'Bienvenue',
  html: '<p>Bienvenue sur la plateforme.</p>',
  createdBy: 'system',
});
// result.publicId, result.status
```

`send` enregistre le message en base et rend la main aussitôt : `status` est l'état initial, pas l'état
final. Le traitement de fond envoie ensuite le message via le compte actif. Pour suivre son évolution,
utiliser `mailAdminService.getMessage(result.publicId)`.

## Services et méthodes

### MailService

Utilisé par les modules métier pour enregistrer un envoi (le message est enregistré en base, il n'est
pas encore envoyé : le traitement de fond s'en charge).

| Méthode              | Rôle                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `send(request)`      | Envoie un message unique. Renvoie `{ publicId, status }`.                                    |
| `sendBatch(request)` | Envoie un envoi groupé à plusieurs destinataires. Renvoie `{ publicId, total, suppressed }`. |

### MailAdminService

Utilisé par les contrôleurs d'administration du projet hôte.

| Domaine         | Méthodes                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Comptes d'envoi | `testAccount`, `activateAccount`, `getActiveAccount`, `listAccounts`, `getAccount`, `createAccount`, `updateAccount`, `setAccountEnabled` |
| Politique       | `getPolicy`, `updatePolicy`                                                                                                               |
| Messages        | `listMessages`, `getMessage`, `retryMessage`, `cancelMessage`                                                                             |
| Envois groupés  | `listBatches`, `getBatch`, `cancelBatch`                                                                                                  |
| Suppressions    | `listSuppressions`, `addSuppression`, `removeSuppression`                                                                                 |

## Codes d'erreur et statuts HTTP conseillés

Toute erreur prévue est une `MailError` avec un code (`MailErrorCode`). Le projet hôte traduit ces codes
en statuts HTTP et en messages, par exemple avec un filtre d'exception NestJS.

| Codes                                                                                                                               | HTTP conseillé | Situation                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------- |
| `mail.INVALID_REQUEST`, `mail.INVALID_SETTINGS`, `mail.ATTACHMENT_TOO_LARGE`                                                        | 400            | Données invalides : `details` liste les champs en cause.            |
| `mail.ACCOUNT_NOT_FOUND`, `mail.MESSAGE_NOT_FOUND`, `mail.BATCH_NOT_FOUND`, `mail.SUPPRESSION_NOT_FOUND`                            | 404            | Élément introuvable.                                                |
| `mail.ACCOUNT_DISABLED`, `mail.ACCOUNT_UNTESTED`, `mail.CONCURRENT_UPDATE`, `mail.MESSAGE_NOT_RETRYABLE`, `mail.SUPPRESSION_EXISTS` | 409            | Action impossible dans l'état actuel.                               |
| `mail.INVALID_OPTIONS`, `mail.SECRET_KEY_UNKNOWN`, `mail.MIGRATION_CHECKSUM_MISMATCH`, `mail.DATABASE_NEWER_THAN_PACKAGE`           | aucun          | Erreur de démarrage ou de configuration : le projet ne démarre pas. |

Les erreurs d'envoi (serveur indisponible, mot de passe refusé...) ne sont pas des exceptions : les
adaptateurs renvoient un résultat classé et le traitement de fond l'enregistre sur le message concerné.

## Droits SQL nécessaires aux migrations

Par défaut (`runMigrationsOnStartup: true`), le compte SQL utilisé par `getPool` doit pouvoir créer un
schéma et des tables au démarrage : rôle `db_ddladmin` sur la base (ou équivalent), en plus des droits de
lecture et d'écriture habituels (`db_datareader`, `db_datawriter`).

Si l'on ne souhaite pas accorder ce droit au compte applicatif courant, mettre `runMigrationsOnStartup:
false` et lancer les migrations à part, avant le démarrage, avec un compte disposant de `db_ddladmin` :

```ts
import { runMailMigrations } from '@productive/mail';

await runMailMigrations(pool);
```

Le compte applicatif courant n'a alors besoin que des droits de lecture et d'écriture normaux.

## Procédure de changement de clé maîtresse

Chaque secret de compte d'envoi est chiffré avec une version numérotée de clé maîtresse (`secretKeys`,
`activeSecretKeyVersion`). Pour changer de clé sans casser les secrets déjà chiffrés :

1. Générer une nouvelle clé de 32 octets : `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
2. L'ajouter à `MAIL_SECRET_KEYS` sous une nouvelle version, **sans retirer l'ancienne**, par exemple
   `1:<ancienne clé>,2:<nouvelle clé>`.
3. Passer `MAIL_ACTIVE_KEY_VERSION` à cette nouvelle version (`2`).
4. Redémarrer le projet. Les nouveaux secrets (nouveaux comptes, secrets modifiés) sont chiffrés avec la
   version 2 ; les secrets existants, chiffrés avec la version 1, restent déchiffrables tant que la clé de
   version 1 reste présente dans `MAIL_SECRET_KEYS`.
5. Une fois certain qu'aucun secret en base n'utilise plus l'ancienne version, retirer cette clé de
   `MAIL_SECRET_KEYS`. Une version absente alors qu'un secret l'utilise encore lève
   `mail.SECRET_KEY_UNKNOWN`.
