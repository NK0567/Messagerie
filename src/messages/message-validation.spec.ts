import {
  validateAttachmentSize,
  validateSendBatchRequest,
  validateSendMailRequest,
} from './message-validation.js';
import type { SendBatchRequest, SendMailRequest } from './message.types.js';

function captureError(fn: () => void): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

function baseRequest(
  overrides: Partial<SendMailRequest> = {},
): SendMailRequest {
  return {
    category: 'TRANSACTIONAL',
    sourceModule: 'test',
    to: [{ address: 'client@example.com' }],
    subject: 'Sujet',
    text: 'Corps du message',
    ...overrides,
  };
}

describe('validateSendMailRequest', () => {
  it('accepte une demande valide', () => {
    expect(() => validateSendMailRequest(baseRequest(), null)).not.toThrow();
  });

  it("refuse l'absence de destinataire", () => {
    const error = captureError(() =>
      validateSendMailRequest(baseRequest({ to: [] }), null),
    );

    expect(error).toMatchObject({
      code: 'mail.INVALID_REQUEST',
      details: { fields: ['to'] },
    });
  });

  it('refuse un objet vide', () => {
    const error = captureError(() =>
      validateSendMailRequest(baseRequest({ subject: '   ' }), null),
    );

    expect(error).toMatchObject({
      code: 'mail.INVALID_REQUEST',
      details: { fields: ['subject'] },
    });
  });

  it("refuse l'absence de corps (ni html ni text)", () => {
    const error = captureError(() =>
      validateSendMailRequest(baseRequest({ text: undefined }), null),
    );

    expect(error).toMatchObject({
      code: 'mail.INVALID_REQUEST',
      details: { fields: ['html', 'text'] },
    });
  });

  it('accepte un corps html sans text', () => {
    expect(() =>
      validateSendMailRequest(
        baseRequest({ text: undefined, html: '<p>Bonjour</p>' }),
        null,
      ),
    ).not.toThrow();
  });

  it('refuse une adresse invalide', () => {
    const error = captureError(() =>
      validateSendMailRequest(
        baseRequest({ to: [{ address: 'pas-une-adresse' }] }),
        null,
      ),
    );

    expect(error).toMatchObject({
      code: 'mail.INVALID_REQUEST',
      details: { fields: ['to', 'cc', 'bcc'] },
    });
  });

  it('refuse des pieces jointes trop volumineuses pour le compte actif', () => {
    const error = captureError(() =>
      validateSendMailRequest(
        baseRequest({
          attachments: [
            {
              fileName: 'gros.pdf',
              contentType: 'application/pdf',
              content: Buffer.alloc(2048),
            },
          ],
        }),
        1,
      ),
    );

    expect(error).toMatchObject({ code: 'mail.ATTACHMENT_TOO_LARGE' });
  });
});

describe('validateAttachmentSize', () => {
  it('ignore la limite quand le compte actif en definit aucune', () => {
    expect(() =>
      validateAttachmentSize(
        [
          {
            fileName: 'gros.pdf',
            contentType: 'application/pdf',
            content: Buffer.alloc(10_000_000),
          },
        ],
        null,
      ),
    ).not.toThrow();
  });

  it('accepte des pieces jointes sous la limite', () => {
    expect(() =>
      validateAttachmentSize(
        [
          {
            fileName: 'petit.pdf',
            contentType: 'application/pdf',
            content: Buffer.alloc(100),
          },
        ],
        10,
      ),
    ).not.toThrow();
  });
});

function baseBatch(
  overrides: Partial<SendBatchRequest> = {},
): SendBatchRequest {
  return {
    label: 'Campagne',
    sourceModule: 'test',
    subject: 'Sujet commun',
    text: 'Corps commun',
    recipients: [{ address: 'a@example.com' }, { address: 'b@example.com' }],
    createdBy: 'admin',
    ...overrides,
  };
}

describe('validateSendBatchRequest', () => {
  it('accepte une demande valide', () => {
    expect(() => validateSendBatchRequest(baseBatch(), null)).not.toThrow();
  });

  it("refuse l'absence de destinataire", () => {
    const error = captureError(() =>
      validateSendBatchRequest(baseBatch({ recipients: [] }), null),
    );

    expect(error).toMatchObject({ code: 'mail.INVALID_REQUEST' });
  });

  it('refuse plus de 10 000 destinataires', () => {
    const recipients = Array.from({ length: 10_001 }, (_, index) => ({
      address: `destinataire${index}@example.com`,
    }));

    const error = captureError(() =>
      validateSendBatchRequest(baseBatch({ recipients }), null),
    );

    expect(error).toMatchObject({ code: 'mail.INVALID_REQUEST' });
  });

  it("refuse un destinataire dont l'objet et le corps effectifs sont vides", () => {
    const error = captureError(() =>
      validateSendBatchRequest(
        baseBatch({
          subject: '',
          text: undefined,
          recipients: [{ address: 'a@example.com' }],
        }),
        null,
      ),
    );

    expect(error).toMatchObject({ code: 'mail.INVALID_REQUEST' });
  });

  it('accepte un destinataire qui personnalise son objet et son corps', () => {
    expect(() =>
      validateSendBatchRequest(
        baseBatch({
          subject: '',
          text: undefined,
          recipients: [
            {
              address: 'a@example.com',
              subject: 'Perso',
              html: '<p>Bonjour</p>',
            },
          ],
        }),
        null,
      ),
    ).not.toThrow();
  });

  it('refuse une adresse de destinataire invalide', () => {
    const error = captureError(() =>
      validateSendBatchRequest(
        baseBatch({ recipients: [{ address: 'pas-une-adresse' }] }),
        null,
      ),
    );

    expect(error).toMatchObject({ code: 'mail.INVALID_REQUEST' });
  });
});
