/**
 * Scénarios de démonstration pour @productive/mail.
 *
 * Ce fichier n'est pas livré avec le package (il reste hors de dist/).
 * Il sert de support au document de test par scénarios : chaque fonction
 * exportée correspond a une ligne "Ce que tu fais" de ce document, et son
 * `console.log` correspond a "Ce que tu dois voir".
 *
 * Le systeme est construit a la main (sans DI NestJS), comme dans les
 * fichiers *.it-spec.ts existants, pour parler a la vraie base SQL Server
 * et au vrai Mailpit du docker-compose.yml du projet.
 */
import { execSync } from 'node:child_process';
import * as sql from 'mssql';
import { AccountRepository } from '../src/accounts/account.repository.js';
import { AccountService } from '../src/accounts/account.service.js';
import { MailAdminService } from '../src/admin/mail-admin.service.js';
import { AlertChecks } from '../src/alerts/alert-checks.js';
import { AlertNotifier } from '../src/alerts/alert-notifier.js';
import { ConfigCache } from '../src/dispatch/config-cache.js';
import { MailDatabase } from '../src/database/mail-database.js';
import { AttemptRepository } from '../src/dispatch/attempt.repository.js';
import { MailDispatcher } from '../src/dispatch/mail-dispatcher.js';
import type { MailAlert, ResolvedMailOptions } from '../src/mail-options.js';
import { MailService } from '../src/messages/mail.service.js';
import { BatchRepository } from '../src/messages/batch.repository.js';
import { MessageRepository } from '../src/messages/message.repository.js';
import { PolicyRepository } from '../src/policy/policy.repository.js';
import { RetentionJob } from '../src/retention/retention.job.js';
import { RetentionRepository } from '../src/retention/retention.repository.js';
import { RoutingService } from '../src/dispatch/routing.service.js';
import { SecretCipher } from '../src/secrets/secret-cipher.js';
import { DiskAttachmentStorage } from '../src/storage/disk-attachment-storage.js';
import { SuppressionRepository } from '../src/messages/suppression.repository.js';
import { SmtpTransport } from '../src/transports/smtp.transport.js';
import { TransportRegistry } from '../src/transports/transport.registry.js';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} manquant dans .env.it`);
  }
  return value;
}

function smtpHost(): string {
  return requireEnv('MAIL_IT_SMTP_HOST');
}
function smtpPort(): number {
  return Number(requireEnv('MAIL_IT_SMTP_PORT'));
}
function smtpUser(): string {
  return requireEnv('MAIL_IT_SMTP_USER');
}
function smtpPassword(): string {
  return requireEnv('MAIL_IT_SMTP_PASSWORD');
}
function mailpitApiBase(): string {
  return `http://localhost:${requireEnv('MAIL_IT_MAILPIT_API_PORT')}/api/v1`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 300,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await sleep(intervalMs);
  }
  throw new Error('Condition non remplie avant expiration du delai');
}

export async function clearMailpitInbox(): Promise<void> {
  await fetch(`${mailpitApiBase()}/messages`, { method: 'DELETE' });
}

interface MailpitMessageSummary {
  To: { Address: string }[];
  Subject: string;
}

export async function listMailpitMessages(): Promise<MailpitMessageSummary[]> {
  const response = await fetch(`${mailpitApiBase()}/messages?limit=500`);
  const body = (await response.json()) as { messages: MailpitMessageSummary[] };
  return body.messages;
}

function smtpSettings(password: 'bonne' | 'mauvaise'): unknown {
  return {
    host: smtpHost(),
    port: smtpPort(),
    security: 'NONE',
    authType: 'LOGIN',
    username: password === 'bonne' ? smtpUser() : 'mauvais-utilisateur',
    rejectUnauthorized: false,
    pool: { maxConnections: 10, maxMessages: 1000 },
    connectionTimeoutMs: 5000,
  };
}

export interface DemoSystem {
  pool: sql.ConnectionPool;
  database: MailDatabase;
  configCache: ConfigCache;
  secretCipher: SecretCipher;
  accountRepository: AccountRepository;
  accountService: AccountService;
  policyRepository: PolicyRepository;
  suppressionRepository: SuppressionRepository;
  attemptRepository: AttemptRepository;
  messageRepository: MessageRepository;
  mailAdminService: MailAdminService;
  mailService: MailService;
  dispatcher: MailDispatcher;
  retentionJob: RetentionJob;
  alertChecks: AlertChecks;
  alerts: MailAlert[];
}

export function buildDemoSystem(
  pool: sql.ConnectionPool,
  storageDir: string,
): DemoSystem {
  const alerts: MailAlert[] = [];
  const options = {
    getPool: () => Promise.resolve(pool),
    storage: new DiskAttachmentStorage(storageDir),
    environment: 'non-production',
    redirectAllTo: ['destinataire-demo@example.com'],
    onAlert: (alert: MailAlert) => {
      alerts.push(alert);
    },
    secretKeys: new Map([[1, Buffer.alloc(32, 7)]]),
    activeSecretKeyVersion: 1,
    worker: {
      enabled: true,
      pollIntervalMs: 500,
      maxClaim: 100,
      concurrency: 4,
      lockSeconds: 120,
    },
    retention: { contentDays: 90, historyMonths: 13 },
  } as unknown as ResolvedMailOptions;

  const database = new MailDatabase(options);
  const secretCipher = new SecretCipher(options);
  const accountRepository = new AccountRepository(database);
  const accountService = new AccountService(
    accountRepository,
    secretCipher,
    options,
  );
  const policyRepository = new PolicyRepository(database);
  const configCache = new ConfigCache(policyRepository, accountService);
  const messageRepository = new MessageRepository(database);
  const batchRepository = new BatchRepository(database);
  const attemptRepository = new AttemptRepository(database);
  const suppressionRepository = new SuppressionRepository(database);
  const transportRegistry = new TransportRegistry();
  transportRegistry.register(new SmtpTransport());
  const routingService = new RoutingService();
  const alertNotifier = new AlertNotifier(options);

  const dispatcher = new MailDispatcher(
    database,
    configCache,
    routingService,
    messageRepository,
    attemptRepository,
    suppressionRepository,
    accountRepository,
    transportRegistry,
    alertNotifier,
    options,
  );

  const mailAdminService = new MailAdminService(
    accountService,
    accountRepository,
    policyRepository,
    database,
    transportRegistry,
    configCache,
    messageRepository,
    batchRepository,
    suppressionRepository,
    dispatcher,
    options,
  );

  const mailService = new MailService(
    messageRepository,
    suppressionRepository,
    mailAdminService,
    database,
    dispatcher,
    options,
  );

  const retentionRepository = new RetentionRepository(database);
  const retentionJob = new RetentionJob(database, retentionRepository, options);

  const alertChecks = new AlertChecks(
    accountRepository,
    attemptRepository,
    alertNotifier,
  );

  return {
    pool,
    database,
    configCache,
    secretCipher,
    accountRepository,
    accountService,
    policyRepository,
    suppressionRepository,
    attemptRepository,
    messageRepository,
    mailAdminService,
    mailService,
    dispatcher,
    retentionJob,
    alertChecks,
    alerts,
  };
}

async function findAccountIdByCode(
  system: DemoSystem,
  code: string,
): Promise<number> {
  const accounts = await system.accountService.list();
  const found = accounts.find((account) => account.code === code);
  if (!found) {
    throw new Error(
      `Compte ${code} introuvable : lancez d'abord le scenario qui le cree.`,
    );
  }
  return found.id;
}

async function clearActivePolicyMember(system: DemoSystem): Promise<void> {
  const policy = await system.policyRepository.getActivePolicy();
  if (!policy) {
    throw new Error('Aucune politique de routage active en base.');
  }
  const request = system.pool.request();
  request.input('policyId', sql.Int, policy.Id);
  await request.query(
    'DELETE FROM mail.RoutingPolicyMember WHERE PolicyId = @policyId;',
  );
}

// ---------------------------------------------------------------------------
// Partie A. Comptes d'envoi
// ---------------------------------------------------------------------------

const DEMO_ACCOUNT_CODE = 'DEMO_SMTP';

export async function a1CreerCompteSmtp(system: DemoSystem): Promise<void> {
  const existing = await system.accountRepository.findByCode(
    DEMO_ACCOUNT_CODE,
  );
  if (existing) {
    console.log(
      `Le compte ${DEMO_ACCOUNT_CODE} existe deja (id ${existing.Id}), on ne le recree pas.`,
    );
    return;
  }

  const account = await system.mailAdminService.createAccount(
    {
      code: DEMO_ACCOUNT_CODE,
      name: 'Compte de demonstration SMTP',
      providerType: 'SMTP',
      settings: smtpSettings('bonne'),
      fromAddress: 'noreply@example.com',
      secret: smtpPassword(),
    },
    'demo',
  );
  console.log(
    `Compte cree : id=${account.id}, code=${account.code}, healthStatus=${account.healthStatus} (ATTENDU: UNTESTED).`,
  );
}

export async function a2TesterCompte(system: DemoSystem): Promise<void> {
  const accountId = await findAccountIdByCode(system, DEMO_ACCOUNT_CODE);
  await clearMailpitInbox();
  const outcome = await system.mailAdminService.testAccount(
    accountId,
    'cible-test@example.com',
    'demo',
  );
  const account = await system.mailAdminService.getAccount(accountId);
  console.log(
    `Resultat du test : status=${outcome.status} (ATTENDU: ACCEPTED). healthStatus du compte=${account.healthStatus} (ATTENDU: OK).`,
  );
  await sleep(500);
  const messages = await listMailpitMessages();
  console.log(
    `Mails recus dans Mailpit : ${messages.length} (ATTENDU: 1, sujet "Test du compte d'envoi ${DEMO_ACCOUNT_CODE}").`,
  );
}

export async function a3ActiverCompte(system: DemoSystem): Promise<void> {
  const accountId = await findAccountIdByCode(system, DEMO_ACCOUNT_CODE);
  await system.mailAdminService.activateAccount(
    accountId,
    { acknowledgeUntested: false },
    'demo',
  );
  const active = await system.mailAdminService.getActiveAccount();
  console.log(
    `Compte actif apres activation : ${active?.code ?? 'aucun'} (ATTENDU: ${DEMO_ACCOUNT_CODE}).`,
  );
}

export async function a4TesterMauvaisMotDePasse(
  system: DemoSystem,
): Promise<void> {
  const codeMauvais = 'DEMO_SMTP_FAUX';
  let accountId: number;
  const existing = await system.accountRepository.findByCode(codeMauvais);
  if (existing) {
    accountId = existing.Id;
  } else {
    const account = await system.mailAdminService.createAccount(
      {
        code: codeMauvais,
        name: 'Compte de demonstration avec mauvais mot de passe',
        providerType: 'SMTP',
        settings: smtpSettings('mauvaise'),
        fromAddress: 'noreply@example.com',
        secret: 'mot-de-passe-invalide',
      },
      'demo',
    );
    accountId = account.id;
  }

  const outcome = await system.mailAdminService.testAccount(
    accountId,
    'cible-test@example.com',
    'demo',
  );
  const account = await system.mailAdminService.getAccount(accountId);
  console.log(
    `Resultat du test avec un mauvais mot de passe : status=${outcome.status} (ATTENDU: FAILED). healthStatus=${account.healthStatus} (ATTENDU: ERROR).`,
  );
}

export async function a5ActiverCompteNonTeste(
  system: DemoSystem,
): Promise<void> {
  const codeNonTeste = 'DEMO_SMTP_NON_TESTE';
  let accountId: number;
  const existing = await system.accountRepository.findByCode(codeNonTeste);
  if (existing) {
    accountId = existing.Id;
  } else {
    const account = await system.mailAdminService.createAccount(
      {
        code: codeNonTeste,
        name: 'Compte jamais teste',
        providerType: 'SMTP',
        settings: smtpSettings('bonne'),
        fromAddress: 'noreply@example.com',
        secret: smtpPassword(),
      },
      'demo',
    );
    accountId = account.id;
  }

  try {
    await system.mailAdminService.activateAccount(
      accountId,
      { acknowledgeUntested: false },
      'demo',
    );
    console.log('ANOMALIE : activation acceptee alors que le compte n-a jamais ete teste.');
  } catch (error) {
    const code = (error as { code?: string }).code;
    console.log(
      `Activation refusee comme attendu, code d'erreur=${code} (ATTENDU: mail.ACCOUNT_UNTESTED).`,
    );
  }
}

// ---------------------------------------------------------------------------
// Partie B. Envoi simple
// ---------------------------------------------------------------------------

export async function b1EnvoyerMailSimple(system: DemoSystem): Promise<void> {
  await clearMailpitInbox();
  const result = await system.mailService.send({
    category: 'TRANSACTIONAL',
    sourceModule: 'demo',
    to: [{ address: 'client-demo@example.com' }],
    subject: 'Mail de demonstration',
    text: 'Corps du mail de demonstration.',
    attachments: [
      {
        fileName: 'piece.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('contenu-pdf-demo'),
      },
    ],
    createdBy: 'demo',
  });
  console.log(
    `Message cree : publicId=${result.publicId}, status=${result.status} (ATTENDU: PENDING).`,
  );

  system.dispatcher.start();
  await waitForCondition(async () => {
    const detail = await system.mailAdminService.getMessage(result.publicId);
    return detail.message.Status === 'SENT';
  }, 10_000);
  await system.dispatcher.stop();

  const detail = await system.mailAdminService.getMessage(result.publicId);
  console.log(`Statut final : ${detail.message.Status} (ATTENDU: SENT).`);
  const messages = await listMailpitMessages();
  console.log(
    `Mails dans Mailpit : ${messages.length} (ATTENDU: 1, redirige vers destinataire-demo@example.com car environment=non-production).`,
  );
}

export async function b2EnvoyerAvecMemeCleIdempotence(
  system: DemoSystem,
): Promise<void> {
  const key = `demo-idempotence-${Date.now()}`;
  const request = {
    category: 'TRANSACTIONAL' as const,
    sourceModule: 'demo',
    idempotencyKey: key,
    to: [{ address: 'client-demo@example.com' }],
    subject: 'Mail idempotent',
    text: 'Corps',
    createdBy: 'demo',
  };
  const [first, second] = await Promise.all([
    system.mailService.send(request),
    system.mailService.send(request),
  ]);
  console.log(
    `publicId du 1er envoi=${first.publicId}, du 2e=${second.publicId} (ATTENDU: identiques).`,
  );
}

export async function b3EnvoyerVersAdresseSupprimee(
  system: DemoSystem,
): Promise<void> {
  const email = 'supprime-demo@example.com';
  const existing = await system.suppressionRepository.findByEmail(email);
  if (!existing) {
    await system.mailAdminService.addSuppression({ email }, 'demo');
  }
  const result = await system.mailService.send({
    category: 'TRANSACTIONAL',
    sourceModule: 'demo',
    to: [{ address: email }],
    subject: 'Mail vers une adresse supprimee',
    text: 'Corps',
    createdBy: 'demo',
  });
  console.log(
    `Statut du message envoye vers une adresse supprimee : ${result.status} (ATTENDU: SUPPRESSED, sans tentative d'envoi).`,
  );
}

export async function b4EnvoyerHtmlAvecImageIntegree(
  system: DemoSystem,
): Promise<void> {
  await clearMailpitInbox();
  const cid = 'logo-demo';
  const result = await system.mailService.send({
    category: 'TRANSACTIONAL',
    sourceModule: 'demo',
    to: [{ address: 'client-demo@example.com' }],
    subject: 'Mail HTML avec image integree',
    html: `<p>Logo integre ci-dessous :</p><img src="cid:${cid}" alt="logo" />`,
    attachments: [
      {
        fileName: 'logo.png',
        contentType: 'image/png',
        contentId: cid,
        content: Buffer.from('contenu-png-demo'),
      },
      {
        fileName: 'piece.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('contenu-pdf-demo'),
      },
    ],
    createdBy: 'demo',
  });

  system.dispatcher.start();
  await waitForCondition(async () => {
    const detail = await system.mailAdminService.getMessage(result.publicId);
    return detail.message.Status === 'SENT';
  }, 10_000);
  await system.dispatcher.stop();

  const messages = await listMailpitMessages();
  const message = messages[0];
  const detailResponse = await fetch(
    `${mailpitApiBase()}/message/${(message as unknown as { ID: string }).ID}`,
  );
  const detail = (await detailResponse.json()) as {
    HTML: string;
    Attachments: { ContentID: string; FileName: string }[];
    Inline: { ContentID: string; FileName: string }[];
  };
  const imageEnCorps = detail.HTML.includes(`cid:${cid}`);
  const imageInline = detail.Inline.some((a) => a.ContentID === cid);
  console.log(
    `Image integree reconnue dans le corps HTML : ${imageEnCorps} (ATTENDU: true). Image presente en piece jointe inline (cote Mailpit) : ${imageInline} (ATTENDU: true). PDF classique toujours en piece jointe normale : ${detail.Attachments.some((a) => a.FileName === 'piece.pdf')} (ATTENDU: true).`,
  );
}

// ---------------------------------------------------------------------------
// Partie C. Suppressions
// ---------------------------------------------------------------------------

const DEMO_SUPPRESSION_EMAIL = 'suppression-demo@example.com';

export async function c1AjouterSuppression(system: DemoSystem): Promise<void> {
  const existing = await system.suppressionRepository.findByEmail(
    DEMO_SUPPRESSION_EMAIL,
  );
  if (existing) {
    console.log(
      `L'adresse ${DEMO_SUPPRESSION_EMAIL} est deja en liste de suppression (id ${existing.Id}).`,
    );
    return;
  }
  const row = await system.mailAdminService.addSuppression(
    { email: DEMO_SUPPRESSION_EMAIL, comment: 'ajoutee par le scenario de demo' },
    'demo',
  );
  console.log(`Suppression creee : id=${row.Id}, email=${row.Email}.`);
}

export async function c2AjouterSuppressionEnDouble(
  system: DemoSystem,
): Promise<void> {
  try {
    await system.mailAdminService.addSuppression(
      { email: DEMO_SUPPRESSION_EMAIL },
      'demo',
    );
    console.log('ANOMALIE : la deuxieme suppression a ete acceptee.');
  } catch (error) {
    const code = (error as { code?: string }).code;
    console.log(
      `Refus attendu, code d'erreur=${code} (ATTENDU: mail.SUPPRESSION_EXISTS).`,
    );
  }
}

export async function c3RetirerSuppression(system: DemoSystem): Promise<void> {
  const existing = await system.suppressionRepository.findByEmail(
    DEMO_SUPPRESSION_EMAIL,
  );
  if (!existing) {
    console.log(
      "Rien a retirer : lancez d'abord le scenario qui cree la suppression.",
    );
    return;
  }
  await system.mailAdminService.removeSuppression(existing.Id, 'demo');
  const after = await system.suppressionRepository.findByEmail(
    DEMO_SUPPRESSION_EMAIL,
  );
  console.log(
    `Suppression apres retrait : ${after ? 'toujours presente (ANOMALIE)' : 'absente (ATTENDU)'}.`,
  );
}

// ---------------------------------------------------------------------------
// Partie D. Envoi groupe et traitement de fond
// ---------------------------------------------------------------------------

export async function d1EnvoyerLotDe50(
  system: DemoSystem,
): Promise<{ publicId: string }> {
  await clearMailpitInbox();
  const recipients = Array.from({ length: 50 }, (_, index) => ({
    address: `demo-lot-${index}@example.com`,
  }));
  const result = await system.mailService.sendBatch({
    label: 'Campagne de demonstration',
    sourceModule: 'demo',
    subject: 'Sujet de la campagne de demonstration',
    text: 'Corps de la campagne.',
    recipients,
    createdBy: 'demo',
  });
  console.log(
    `Lot cree : publicId=${result.publicId}, total=${result.total} (ATTENDU: 50), supprimes=${result.suppressed} (ATTENDU: 0).`,
  );
  return { publicId: result.publicId };
}

async function findLatestDemoBatchPublicId(
  system: DemoSystem,
): Promise<string> {
  const request = system.pool.request();
  const result = await request.query<{ PublicId: string }>(`
    SELECT TOP 1 PublicId FROM mail.MailBatch
    WHERE Label = 'Campagne de demonstration'
    ORDER BY CreatedAt DESC;
  `);
  const row = result.recordset[0];
  if (!row) {
    throw new Error(
      "Aucun lot de demonstration trouve : lancez d'abord le scenario D1.",
    );
  }
  return row.PublicId;
}

export async function d2SuivreProgressionEtEnvoyer(
  system: DemoSystem,
): Promise<void> {
  // Reprend le lot cree par D1 (ne recree pas de lot : deux lots simultanement
  // dispatches doubleraient les mails recus dans Mailpit).
  const publicId = await findLatestDemoBatchPublicId(system);

  system.dispatcher.start();
  await sleep(1000);
  const enCours = await system.mailAdminService.getBatch(publicId);
  console.log(
    `Progression en cours : PENDING=${enCours.counts.PENDING ?? 0}, PROCESSING=${enCours.counts.PROCESSING ?? 0}, SENT=${enCours.counts.SENT ?? 0} sur 50 (une partie seulement, l'envoi est encore en cours).`,
  );

  await waitForCondition(async () => {
    const batch = await system.mailAdminService.getBatch(publicId);
    return (batch.counts.SENT ?? 0) >= 50;
  }, 30_000);
  await system.dispatcher.stop();

  const termine = await system.mailAdminService.getBatch(publicId);
  console.log(
    `Progression finale : status=${termine.status} (ATTENDU: IN_PROGRESS -- le module ne fait jamais passer un lot a COMPLETED, meme une fois tous les messages SENT), SENT=${termine.counts.SENT ?? 0} (ATTENDU: 50).`,
  );
  const messages = await listMailpitMessages();
  console.log(`Mails recus dans Mailpit : ${messages.length} (ATTENDU: 50).`);
}

// ---------------------------------------------------------------------------
// Partie E. Relance et annulation
// ---------------------------------------------------------------------------

export async function e1AnnulerMessageEnAttente(
  system: DemoSystem,
): Promise<void> {
  const result = await system.mailService.send({
    category: 'TRANSACTIONAL',
    sourceModule: 'demo',
    to: [{ address: 'a-annuler@example.com' }],
    subject: 'Mail qui sera annule',
    text: 'Corps',
    createdBy: 'demo',
  });
  await system.mailAdminService.cancelMessage(result.publicId, 'demo');
  const detail = await system.mailAdminService.getMessage(result.publicId);
  console.log(`Statut apres annulation : ${detail.message.Status} (ATTENDU: CANCELLED).`);

  try {
    await system.mailAdminService.cancelMessage(result.publicId, 'demo');
    console.log('ANOMALIE : une deuxieme annulation a ete acceptee.');
  } catch (error) {
    const code = (error as { code?: string }).code;
    console.log(
      `Deuxieme annulation refusee comme attendu, code=${code} (ATTENDU: mail.MESSAGE_NOT_FOUND).`,
    );
  }
}

export async function e2PanneMailpitPuisRelance(
  system: DemoSystem,
): Promise<void> {
  const policy = await system.policyRepository.getActivePolicy();
  if (!policy) {
    throw new Error('Aucune politique active.');
  }
  const originalDelays = policy.RetryDelaysSeconds;
  const request = system.pool.request();
  request.input('delays', sql.VarChar(100), '2');
  request.input('id', sql.Int, policy.Id);
  await request.query(
    'UPDATE mail.RoutingPolicy SET RetryDelaysSeconds = @delays, MaxAttempts = 1 WHERE Id = @id;',
  );

  try {
    execSync('docker compose stop mailpit', { cwd: process.cwd() });

    const sent = await system.mailService.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'demo',
      to: [{ address: 'relance-demo@example.com' }],
      subject: 'Mail a relancer',
      text: 'Corps',
      createdBy: 'demo',
    });

    // Une seule instance de dispatcher pour tout le scenario : start()
    // ne fait plus rien une fois stop() appele une premiere fois (le
    // dispatcher ne se "relance" pas), donc on le laisse tourner en continu.
    system.dispatcher.start();
    await waitForCondition(async () => {
      const detail = await system.mailAdminService.getMessage(sent.publicId);
      return detail.message.Status === 'FAILED';
    }, 15_000);
    console.log("Statut pendant la panne : FAILED (ATTENDU), Mailpit est arrete.");

    execSync('docker compose start mailpit', { cwd: process.cwd() });
    await waitForCondition(async () => {
      try {
        const response = await fetch(`${mailpitApiBase()}/messages`);
        return response.ok;
      } catch {
        return false;
      }
    }, 15_000);

    await system.mailAdminService.retryMessage(sent.publicId, 'demo');
    await waitForCondition(async () => {
      const detail = await system.mailAdminService.getMessage(sent.publicId);
      return detail.message.Status === 'SENT';
    }, 10_000);
    await system.dispatcher.stop();
    console.log('Statut apres relance manuelle et redemarrage de Mailpit : SENT (ATTENDU).');
  } finally {
    const restore = system.pool.request();
    restore.input('delays', sql.VarChar(100), originalDelays);
    restore.input('maxAttempts', sql.TinyInt, policy.MaxAttempts);
    restore.input('id', sql.Int, policy.Id);
    await restore.query(
      'UPDATE mail.RoutingPolicy SET RetryDelaysSeconds = @delays, MaxAttempts = @maxAttempts WHERE Id = @id;',
    );
  }
}

// ---------------------------------------------------------------------------
// Partie F. Alertes
// ---------------------------------------------------------------------------

export async function f1AucunCompteActif(system: DemoSystem): Promise<void> {
  await clearActivePolicyMember(system);
  await system.mailService.send({
    category: 'TRANSACTIONAL',
    sourceModule: 'demo',
    to: [{ address: 'sans-compte@example.com' }],
    subject: 'Mail sans compte actif',
    text: 'Corps',
    createdBy: 'demo',
  });

  system.dispatcher.start();
  await sleep(1500);
  await system.dispatcher.stop();

  const alerte = system.alerts.find((a) => a.type === 'NO_ACTIVE_ACCOUNT');
  console.log(
    alerte
      ? `Alerte recue : type=${alerte.type}, message="${alerte.message}" (ATTENDU).`
      : "ANOMALIE : aucune alerte NO_ACTIVE_ACCOUNT recue (verifiez qu'un message est bien en attente).",
  );

  await system.mailAdminService.activateAccount(
    await findAccountIdByCode(system, DEMO_ACCOUNT_CODE),
    { acknowledgeUntested: false },
    'demo',
  );
  console.log(`Compte ${DEMO_ACCOUNT_CODE} reactive pour les scenarios suivants.`);
}

export async function f2SecretQuiExpireBientot(
  system: DemoSystem,
): Promise<void> {
  const accountId = await findAccountIdByCode(system, DEMO_ACCOUNT_CODE);
  const request = system.pool.request();
  request.input('expiresAt', sql.DateTime2, new Date(Date.now() + 5 * 24 * 60 * 60 * 1000));
  request.input('id', sql.Int, accountId);
  await request.query(
    'UPDATE mail.ProviderAccount SET SecretExpiresAt = @expiresAt WHERE Id = @id;',
  );

  system.alertChecks.start();
  await sleep(500);
  system.alertChecks.stop();

  const alerte = system.alerts.find((a) => a.type === 'SECRET_EXPIRING');
  console.log(
    alerte
      ? `Alerte recue : type=${alerte.type}, message="${alerte.message}" (ATTENDU).`
      : 'ANOMALIE : aucune alerte SECRET_EXPIRING recue.',
  );

  const clear = system.pool.request();
  clear.input('id', sql.Int, accountId);
  await clear.query(
    'UPDATE mail.ProviderAccount SET SecretExpiresAt = NULL WHERE Id = @id;',
  );
}

async function updateAccountLimits(
  system: DemoSystem,
  accountId: number,
  patch: { maxMessagesPerMinute?: number | null; maxRecipientsPerDay?: number | null },
): Promise<void> {
  const account = await system.mailAdminService.getAccount(accountId);
  await system.mailAdminService.updateAccount(
    accountId,
    {
      rowVersion: account.rowVersion,
      name: account.name,
      settings: account.settings,
      fromAddress: account.fromAddress,
      fromName: account.fromName,
      replyToAddress: account.replyToAddress,
      maxMessagesPerMinute:
        patch.maxMessagesPerMinute !== undefined
          ? patch.maxMessagesPerMinute
          : account.maxMessagesPerMinute,
      maxRecipientsPerDay:
        patch.maxRecipientsPerDay !== undefined
          ? patch.maxRecipientsPerDay
          : account.maxRecipientsPerDay,
      maxMessageSizeKb: account.maxMessageSizeKb,
    },
    'demo',
  );
  // MailAdminService.updateAccount() ne purge pas le cache de configuration
  // (seuls createAccount/activateAccount/setAccountEnabled le font) : sans
  // cette purge explicite, le dispatcher continue de voir l'ancienne limite
  // jusqu'a 30 secondes (duree de vie du cache), meme apres la restauration.
  system.configCache.invalidate();
}

async function getLast24hRecipients(
  system: DemoSystem,
  accountId: number,
): Promise<number> {
  const request = system.pool.request();
  request.input('accountId', sql.Int, accountId);
  const result = await request.query<{ Total: number }>(`
    SELECT ISNULL(SUM(a.RecipientCount), 0) AS Total
    FROM mail.DeliveryAttempt a
    WHERE a.ProviderAccountId = @accountId
      AND a.StartedAt > DATEADD(HOUR, -24, SYSUTCDATETIME());
  `);
  return result.recordset[0].Total;
}

const SUJET_MAIL_BLOQUE = 'Mail bloque par la limite quotidienne';

export async function f3LimiteQuotidienneAtteinte(
  system: DemoSystem,
): Promise<void> {
  const accountId = await findAccountIdByCode(system, DEMO_ACCOUNT_CODE);

  // Si un lancement precedent de ce scenario a ete interrompu avant la fin,
  // un message a pu rester en PENDING et fausserait la file d'attente du
  // dispatcher (il serait reclame avant le nouveau message de ce lancement).
  const nettoyage = system.pool.request();
  nettoyage.input('subject', sql.NVarChar, SUJET_MAIL_BLOQUE);
  await nettoyage.query(
    "DELETE FROM mail.Message WHERE Status = 'PENDING' AND Subject = @subject;",
  );

  // Le compte de demonstration a deja servi a d'autres scenarios dans les
  // dernieres 24h : on cale la limite exactement sur l'usage deja enregistre
  // (et jamais en dessous de 0), de sorte que le quota du jour soit toujours
  // considere comme deja atteint, que la base soit neuve ou deja utilisee.
  const dejaEnvoyes = await getLast24hRecipients(system, accountId);
  await updateAccountLimits(system, accountId, {
    maxRecipientsPerDay: dejaEnvoyes,
  });

  try {
    const bloque = await system.mailService.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'demo',
      to: [{ address: 'limite-demo@example.com' }],
      subject: SUJET_MAIL_BLOQUE,
      text: 'Corps',
      createdBy: 'demo',
    });

    system.dispatcher.start();
    await sleep(2000);
    await system.dispatcher.stop();

    const detail = await system.mailAdminService.getMessage(bloque.publicId);
    const alerte = system.alerts.find((a) => a.type === 'DAILY_LIMIT_REACHED');
    console.log(
      alerte
        ? `Alerte recue : type=${alerte.type}, message="${alerte.message}" (ATTENDU).`
        : 'ANOMALIE : aucune alerte DAILY_LIMIT_REACHED recue.',
    );
    console.log(
      `Statut du mail : ${detail.message.Status} (ATTENDU: PENDING -- retenu car le quota du jour (${dejaEnvoyes}) est deja atteint).`,
    );
  } finally {
    await updateAccountLimits(system, accountId, { maxRecipientsPerDay: null });
  }
}

// ---------------------------------------------------------------------------
// Partie G. Purge de retention
// ---------------------------------------------------------------------------

export async function g1PurgerContenuVieuxMessage(
  system: DemoSystem,
): Promise<void> {
  const sent = await system.mailService.send({
    category: 'TRANSACTIONAL',
    sourceModule: 'demo',
    to: [{ address: 'vieux-message@example.com' }],
    subject: 'Vieux message',
    text: 'Corps qui doit etre purge',
    createdBy: 'demo',
  });

  system.dispatcher.start();
  await waitForCondition(async () => {
    const detail = await system.mailAdminService.getMessage(sent.publicId);
    return detail.message.Status === 'SENT';
  }, 10_000);
  await system.dispatcher.stop();

  const backdate = system.pool.request();
  backdate.input('publicId', sql.UniqueIdentifier, sent.publicId);
  backdate.input(
    'createdAt',
    sql.DateTime2,
    new Date(Date.now() - 95 * 24 * 60 * 60 * 1000),
  );
  await backdate.query(
    'UPDATE mail.Message SET CreatedAt = @createdAt WHERE PublicId = @publicId;',
  );
  console.log('Message recule artificiellement a 95 jours (pour ne pas attendre 90 jours).');

  system.retentionJob.start();
  await waitForCondition(async () => {
    const request = system.pool.request();
    request.input('publicId', sql.UniqueIdentifier, sent.publicId);
    const result = await request.query<{ ContentPurgedAt: Date | null }>(
      'SELECT ContentPurgedAt FROM mail.Message WHERE PublicId = @publicId;',
    );
    return result.recordset[0]?.ContentPurgedAt !== null;
  }, 10_000);
  await system.retentionJob.stop();

  const after = system.pool.request();
  after.input('publicId', sql.UniqueIdentifier, sent.publicId);
  const row = await after.query<{ BodyText: string | null }>(
    'SELECT BodyText FROM mail.Message WHERE PublicId = @publicId;',
  );
  console.log(
    `BodyText apres purge : ${row.recordset[0]?.BodyText ?? 'NULL'} (ATTENDU: NULL).`,
  );
}

export async function g2PurgerVieuxMessageEtSonLot(
  system: DemoSystem,
): Promise<void> {
  const batch = await system.mailService.sendBatch({
    label: 'Lot a purger',
    sourceModule: 'demo',
    subject: 'Sujet du lot a purger',
    text: 'Corps',
    recipients: [{ address: 'lot-a-purger@example.com' }],
    createdBy: 'demo',
  });

  system.dispatcher.start();
  await waitForCondition(async () => {
    const b = await system.mailAdminService.getBatch(batch.publicId);
    return (b.counts.SENT ?? 0) >= 1;
  }, 10_000);
  await system.dispatcher.stop();

  const backdateMessages = system.pool.request();
  backdateMessages.input('publicId', sql.UniqueIdentifier, batch.publicId);
  backdateMessages.input(
    'createdAt',
    sql.DateTime2,
    new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
  );
  await backdateMessages.query(`
    UPDATE m SET m.CreatedAt = @createdAt
    FROM mail.Message m
    JOIN mail.MailBatch b ON b.Id = m.BatchId
    WHERE b.PublicId = @publicId;
  `);
  const backdateBatch = system.pool.request();
  backdateBatch.input('publicId', sql.UniqueIdentifier, batch.publicId);
  backdateBatch.input(
    'createdAt',
    sql.DateTime2,
    new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
  );
  await backdateBatch.query(
    'UPDATE mail.MailBatch SET CreatedAt = @createdAt WHERE PublicId = @publicId;',
  );
  console.log('Message et lot recules artificiellement a 400 jours (plus de 13 mois).');

  system.retentionJob.start();
  await waitForCondition(async () => {
    const request = system.pool.request();
    request.input('publicId', sql.UniqueIdentifier, batch.publicId);
    const result = await request.query<{ Total: number }>(
      'SELECT COUNT(*) AS Total FROM mail.MailBatch WHERE PublicId = @publicId;',
    );
    return result.recordset[0].Total === 0;
  }, 10_000);
  await system.retentionJob.stop();

  console.log('Le lot a disparu de la base (ATTENDU : purge complete, message + lot).');
}

// ---------------------------------------------------------------------------
// Partie H. Limite de debit et bascule de compte
// ---------------------------------------------------------------------------

export async function h1LimiteDeDebit(system: DemoSystem): Promise<void> {
  const accountId = await findAccountIdByCode(system, DEMO_ACCOUNT_CODE);
  const policy = await system.policyRepository.getActivePolicy();
  if (!policy) {
    throw new Error('Aucune politique active.');
  }
  const originalBulkShare = policy.BulkRateSharePercent;
  await updateAccountLimits(system, accountId, { maxMessagesPerMinute: 12 });
  const shareRequest = system.pool.request();
  shareRequest.input('share', sql.Int, 100);
  shareRequest.input('id', sql.Int, policy.Id);
  await shareRequest.query(
    'UPDATE mail.RoutingPolicy SET BulkRateSharePercent = @share WHERE Id = @id;',
  );
  // Cette mise a jour SQL directe contourne MailAdminService.updatePolicy()
  // (qui purge le cache) : on purge donc nous-memes.
  system.configCache.invalidate();

  let lot: Awaited<ReturnType<typeof system.mailService.sendBatch>> | undefined;
  try {
    await clearMailpitInbox();
    const recipients = Array.from({ length: 20 }, (_, index) => ({
      address: `demo-debit-${index}@example.com`,
    }));
    lot = await system.mailService.sendBatch({
      label: 'Campagne limite de debit',
      sourceModule: 'demo',
      subject: 'Sujet limite de debit',
      text: 'Corps.',
      recipients,
      createdBy: 'demo',
    });

    // Le dispatcher ne peut pas etre redemarre apres un stop() (start() est
    // un no-op une fois stopped=true) : on le laisse tourner en continu et on
    // ne l'arrete qu'une seule fois, tout a la fin, apres le nettoyage.
    system.dispatcher.start();
    await sleep(8000);

    const batch = await system.mailAdminService.getBatch(lot.publicId);
    console.log(
      `Compte limite a 12 messages/minute : apres 8 secondes, SENT=${batch.counts.SENT ?? 0} sur 20 (ATTENDU: nettement moins que 20, la limite empeche un envoi immediat de tout le lot).`,
    );
  } finally {
    await updateAccountLimits(system, accountId, { maxMessagesPerMinute: null });
    const restoreShare = system.pool.request();
    restoreShare.input('share', sql.Int, originalBulkShare);
    restoreShare.input('id', sql.Int, policy.Id);
    await restoreShare.query(
      'UPDATE mail.RoutingPolicy SET BulkRateSharePercent = @share WHERE Id = @id;',
    );
    system.configCache.invalidate();
    // On vide entierement le lot avant de rendre la main : un scenario
    // suivant qui pose sa propre limite sur ce meme compte (H2) se base sur
    // l'usage mesure a cet instant, et des messages de CE lot encore PENDING
    // seraient reclames en priorite (plus anciens), faussant sa marge.
    if (lot) {
      const publicId = lot.publicId;
      await waitForCondition(async () => {
        const current = await system.mailAdminService.getBatch(publicId);
        return (current.counts.SENT ?? 0) >= 20;
      }, 15_000);
    }
    await system.dispatcher.stop();
  }
}

export async function h2BasculeDeCompteEnCours(
  system: DemoSystem,
): Promise<void> {
  const codeSecours = 'DEMO_SMTP_SECOURS';
  let secoursId: number;
  const existing = await system.accountRepository.findByCode(codeSecours);
  if (existing) {
    secoursId = existing.Id;
  } else {
    const account = await system.mailAdminService.createAccount(
      {
        code: codeSecours,
        name: 'Compte de secours SMTP',
        providerType: 'SMTP',
        settings: smtpSettings('bonne'),
        fromAddress: 'noreply-secours@example.com',
        secret: smtpPassword(),
      },
      'demo',
    );
    secoursId = account.id;
    await system.mailAdminService.testAccount(secoursId, 'cible-test@example.com', 'demo');
  }
  const principalId = await findAccountIdByCode(system, DEMO_ACCOUNT_CODE);
  await system.mailAdminService.activateAccount(
    principalId,
    { acknowledgeUntested: false },
    'demo',
  );

  // Sans limite, Mailpit etant local, un lot de 20 partirait en une seule
  // passe de polling (quelques centaines de ms) : on ne pourrait jamais
  // "surprendre" l'envoi en cours pour y basculer de compte. On ralentit
  // donc volontairement le compte principal le temps de cette demonstration,
  // via la limite quotidienne (maxRecipientsPerDay) plutot que la limite par
  // minute : cette derniere depend d'une fenetre glissante de 60 secondes et
  // d'un partage groupe/non-groupe (bulkRateSharePercent) qui la rendent trop
  // sensible a ce que les scenarios precedents (H1 notamment) viennent de
  // faire. La limite quotidienne, elle, plafonne directement et de la meme
  // facon les envois groupes et individuels, sans ce partage.
  const dejaEnvoyesAujourdhui = await getLast24hRecipients(system, principalId);
  await updateAccountLimits(system, principalId, {
    maxRecipientsPerDay: dejaEnvoyesAujourdhui + 3,
  });

  try {
    await clearMailpitInbox();
    const recipients = Array.from({ length: 20 }, (_, index) => ({
      address: `demo-bascule-${index}@example.com`,
    }));
    const lot = await system.mailService.sendBatch({
      label: 'Campagne bascule de compte',
      sourceModule: 'demo',
      subject: 'Sujet bascule de compte',
      text: 'Corps.',
      recipients,
      createdBy: 'demo',
    });

    const repartitionRequest = () => {
      const request = system.pool.request();
      request.input('publicId', sql.UniqueIdentifier, lot.publicId);
      return request.query<{ SentViaAccountId: number | null; Total: number }>(`
        SELECT m.SentViaAccountId, COUNT(*) AS Total
        FROM mail.Message m
        JOIN mail.MailBatch b ON b.Id = m.BatchId
        WHERE b.PublicId = @publicId
        GROUP BY m.SentViaAccountId;
      `);
    };

    system.dispatcher.start();
    // On attend ici une preuve reelle (au moins un message de CE lot deja
    // SENT via le compte principal) plutot qu'une duree fixe arbitraire :
    // l'envoi vers Mailpit en local est trop rapide et variable pour qu'un
    // simple sleep() garantisse de "surprendre" l'envoi au bon moment.
    await waitForCondition(async () => {
      const current = await repartitionRequest();
      return current.recordset.some(
        (row) => row.SentViaAccountId === principalId && row.Total >= 1,
      );
    }, 10_000);
    await system.mailAdminService.activateAccount(
      secoursId,
      { acknowledgeUntested: false },
      'demo',
    );
    console.log(
      `Compte ${codeSecours} active pendant que le lot est encore en cours d'envoi.`,
    );

    await waitForCondition(async () => {
      const batch = await system.mailAdminService.getBatch(lot.publicId);
      return (batch.counts.SENT ?? 0) >= 20;
    }, 15_000);
    await system.dispatcher.stop();

    const result = await repartitionRequest();
    console.log(
      `Repartition des 20 messages par compte ayant reellement envoye : ${JSON.stringify(result.recordset)} (ATTENDU: deux comptes differents apparaissent, aucun message perdu).`,
    );
  } finally {
    await updateAccountLimits(system, principalId, {
      maxRecipientsPerDay: null,
    });
    await system.mailAdminService.activateAccount(
      principalId,
      { acknowledgeUntested: false },
      'demo',
    );
    console.log(`Compte ${DEMO_ACCOUNT_CODE} reactive pour les scenarios suivants.`);
  }
}
