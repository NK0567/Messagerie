import {
  buildFileAttachment,
  buildMessagePayload,
  buildSendMailBody,
} from './graph-payload.js';
import type { OutboundMail } from './transport.types.js';

function baseMail(overrides: Partial<OutboundMail> = {}): OutboundMail {
  return {
    publicId: 'id-1',
    from: { address: 'noreply@example.com' },
    to: [{ address: 'destinataire@example.com' }],
    cc: [],
    bcc: [],
    subject: 'Sujet du message',
    attachments: [],
    ...overrides,
  };
}

describe('buildMessagePayload', () => {
  it('construit le corps attendu pour un mail texte', () => {
    const mail = baseMail({ text: 'Bonjour en texte brut' });

    const payload = buildMessagePayload(mail, { includeAttachments: true });

    expect(payload).toEqual({
      subject: 'Sujet du message',
      body: { contentType: 'Text', content: 'Bonjour en texte brut' },
      toRecipients: [{ emailAddress: { address: 'destinataire@example.com' } }],
      ccRecipients: [],
      bccRecipients: [],
    });
  });

  it('construit le corps attendu pour un mail HTML avec copie', () => {
    const mail = baseMail({
      html: '<p>Bonjour</p>',
      cc: [{ address: 'copie@example.com', name: 'Copie' }],
      replyTo: 'reponse@example.com',
    });

    const payload = buildMessagePayload(mail, { includeAttachments: true });

    expect(payload).toEqual({
      subject: 'Sujet du message',
      body: { contentType: 'HTML', content: '<p>Bonjour</p>' },
      toRecipients: [{ emailAddress: { address: 'destinataire@example.com' } }],
      ccRecipients: [
        { emailAddress: { address: 'copie@example.com', name: 'Copie' } },
      ],
      bccRecipients: [],
      replyTo: [{ emailAddress: { address: 'reponse@example.com' } }],
    });
  });

  it("n'inclut pas les pieces jointes quand includeAttachments vaut false", () => {
    const mail = baseMail({
      html: '<p>Bonjour</p>',
      attachments: [
        {
          fileName: 'a.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('x'),
        },
      ],
    });

    const payload = buildMessagePayload(mail, { includeAttachments: false });

    expect(payload.attachments).toBeUndefined();
  });

  it('inclut les pieces jointes avec isInline et contentId pour une image integree', () => {
    const mail = baseMail({
      html: '<p>Bonjour <img src="cid:logo"/></p>',
      attachments: [
        {
          fileName: 'logo.png',
          contentType: 'image/png',
          content: Buffer.from('donnee-image'),
          contentId: 'logo',
        },
        {
          fileName: 'document.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('donnee-pdf'),
        },
      ],
    });

    const payload = buildMessagePayload(mail, { includeAttachments: true });

    expect(payload.attachments).toEqual([
      {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: 'logo.png',
        contentType: 'image/png',
        contentBytes: Buffer.from('donnee-image').toString('base64'),
        isInline: true,
        contentId: 'logo',
      },
      {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: 'document.pdf',
        contentType: 'application/pdf',
        contentBytes: Buffer.from('donnee-pdf').toString('base64'),
      },
    ]);
  });
});

describe('buildFileAttachment', () => {
  it('ne renseigne ni isInline ni contentId quand il n y a pas de contentId', () => {
    const attachment = buildFileAttachment({
      fileName: 'a.pdf',
      contentType: 'application/pdf',
      content: Buffer.from('x'),
    });

    expect(attachment.isInline).toBeUndefined();
    expect(attachment.contentId).toBeUndefined();
  });
});

describe('buildSendMailBody', () => {
  it('enveloppe le message avec saveToSentItems', () => {
    const mail = baseMail({ text: 'Bonjour' });

    const body = buildSendMailBody(mail, true);

    expect(body.saveToSentItems).toBe(true);
    expect(body.message.subject).toBe('Sujet du message');
  });
});
