import { execSync } from 'node:child_process';
import type { ResolvedAccount } from '../accounts/account.types.js';
import { SmtpTransport } from './smtp.transport.js';
import type { OutboundMail } from './transport.types.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} manquant dans .env.it`);
  }
  return value;
}

process.loadEnvFile('.env.it');

const SMTP_HOST = requireEnv('MAIL_IT_SMTP_HOST');
const SMTP_PORT = Number(requireEnv('MAIL_IT_SMTP_PORT'));
const SMTP_USER = requireEnv('MAIL_IT_SMTP_USER');
const SMTP_PASSWORD = requireEnv('MAIL_IT_SMTP_PASSWORD');
const MAILPIT_API_BASE = `http://localhost:${requireEnv('MAIL_IT_MAILPIT_API_PORT')}/api/v1`;

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUAAdafFEcAAAAASUVORK5CYII=',
  'base64',
);

const TINY_PDF = Buffer.from(
  [
    '%PDF-1.1',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 3 3]>>endobj',
    'trailer<</Root 1 0 R>>',
  ].join('\n'),
  'utf8',
);

function buildAccount(id: number, secret: string): ResolvedAccount {
  return {
    id,
    code: `IT_SMTP_${id}`,
    providerType: 'SMTP',
    settings: {
      host: SMTP_HOST,
      port: SMTP_PORT,
      security: 'NONE',
      authType: 'LOGIN',
      username: SMTP_USER,
      rejectUnauthorized: false,
      pool: { maxConnections: 2, maxMessages: 10 },
      connectionTimeoutMs: 5000,
    },
    fromAddress: 'noreply@example.com',
    fromName: 'Test Productive',
    replyToAddress: null,
    secret,
  };
}

function buildMail(publicId: string, withAttachments: boolean): OutboundMail {
  return {
    publicId,
    from: { address: 'noreply@example.com', name: 'Test Productive' },
    to: [{ address: 'destinataire@example.com' }],
    cc: [],
    bcc: [],
    subject: `Message de test ${publicId}`,
    html: withAttachments
      ? '<p>Bonjour, voici une image : <img src="cid:logo-test"/></p>'
      : '<p>Bonjour</p>',
    text: 'Bonjour',
    attachments: withAttachments
      ? [
          {
            fileName: 'logo.png',
            contentType: 'image/png',
            content: TINY_PNG,
            contentId: 'logo-test',
          },
          {
            fileName: 'document.pdf',
            contentType: 'application/pdf',
            content: TINY_PDF,
          },
        ]
      : [],
  };
}

async function clearMailpitInbox(): Promise<void> {
  await fetch(`${MAILPIT_API_BASE}/messages`, { method: 'DELETE' });
}

async function findMailpitMessageBySubject(
  subject: string,
): Promise<{ ID: string }> {
  const response = await fetch(`${MAILPIT_API_BASE}/messages`);
  const body = (await response.json()) as {
    messages: Array<{ ID: string; Subject: string }>;
  };
  const message = body.messages.find(
    (candidate) => candidate.Subject === subject,
  );
  if (!message) {
    throw new Error(
      `Message avec le sujet "${subject}" introuvable dans Mailpit`,
    );
  }
  return message;
}

async function getMailpitMessage(id: string): Promise<{
  Attachments: Array<{ FileName: string; ContentType: string }>;
  Inline: Array<{ FileName: string; ContentType: string; ContentID: string }>;
}> {
  const response = await fetch(`${MAILPIT_API_BASE}/message/${id}`);
  return (await response.json()) as {
    Attachments: Array<{ FileName: string; ContentType: string }>;
    Inline: Array<{ FileName: string; ContentType: string; ContentID: string }>;
  };
}

async function waitForMailpitReady(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(`${MAILPIT_API_BASE}/messages`);
      if (response.ok) {
        return;
      }
    } catch {
      // Mailpit n'est pas encore pret, on reessaie.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Mailpit ne repond pas apres redemarrage');
}

describe('SmtpTransport (integration Mailpit)', () => {
  let transport: SmtpTransport;

  beforeEach(() => {
    transport = new SmtpTransport();
  });

  afterEach(async () => {
    await transport.releaseAll();
  });

  it('envoie un mail HTML avec une image integree et un PDF, recu par Mailpit', async () => {
    await clearMailpitInbox();
    const mail = buildMail('avec-pieces-jointes', true);

    const outcome = await transport.send(mail, buildAccount(1, SMTP_PASSWORD));

    expect(outcome.status).toBe('ACCEPTED');

    const summary = await findMailpitMessageBySubject(mail.subject);
    const message = await getMailpitMessage(summary.ID);
    const allParts = [...message.Attachments, ...message.Inline];

    expect(allParts.some((part) => part.FileName === 'logo.png')).toBe(true);
    expect(allParts.some((part) => part.FileName === 'document.pdf')).toBe(
      true,
    );
  });

  it('un mauvais mot de passe donne la classe AUTH', async () => {
    const outcome = await transport.send(
      buildMail('mauvais-mot-de-passe', false),
      buildAccount(2, 'mot-de-passe-invalide'),
    );

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.errorClass).toBe('AUTH');
    }
  });

  it('Mailpit arrete donne la classe TRANSIENT', async () => {
    execSync('docker compose stop mailpit', { cwd: process.cwd() });
    try {
      const outcome = await transport.send(
        buildMail('mailpit-arrete', false),
        buildAccount(3, SMTP_PASSWORD),
      );

      expect(outcome.status).toBe('FAILED');
      if (outcome.status === 'FAILED') {
        expect(outcome.errorClass).toBe('TRANSIENT');
      }
    } finally {
      execSync('docker compose start mailpit', { cwd: process.cwd() });
      await waitForMailpitReady();
    }
  }, 60_000);

  it('verify reussit avec le bon mot de passe', async () => {
    const outcome = await transport.verify(buildAccount(4, SMTP_PASSWORD));

    expect(outcome.status).toBe('ACCEPTED');
  });
});
