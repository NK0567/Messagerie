import {
  applyRedirect,
  normalizeAddress,
  normalizeRecipients,
  toMailAddress,
} from './recipient-rules.js';
import type { OutboundMail } from '../transports/transport.types.js';

describe('toMailAddress', () => {
  it('convertit une chaine en MailAddress', () => {
    expect(toMailAddress('a@b.com')).toEqual({ address: 'a@b.com' });
  });

  it('laisse un MailAddress deja construit inchange', () => {
    const address = { address: 'a@b.com', name: 'A' };
    expect(toMailAddress(address)).toBe(address);
  });
});

describe('normalizeAddress', () => {
  it('met en minuscules et retire les espaces', () => {
    expect(normalizeAddress('  Destinataire@Exemple.COM  ')).toBe(
      'destinataire@exemple.com',
    );
  });
});

describe('normalizeRecipients', () => {
  it('normalise la casse et les espaces', () => {
    expect(normalizeRecipients([' A@B.COM '])).toEqual([
      { address: 'a@b.com' },
    ]);
  });

  it('retire les doublons en conservant le premier nom rencontre', () => {
    const result = normalizeRecipients([
      { address: 'A@B.com', name: 'Premier' },
      'a@b.com',
      { address: 'a@b.com', name: 'Second' },
    ]);
    expect(result).toEqual([{ address: 'a@b.com', name: 'Premier' }]);
  });

  it('accepte un melange de chaines et de MailAddress', () => {
    const result = normalizeRecipients([
      'x@y.com',
      { address: 'z@w.com', name: 'Z' },
    ]);
    expect(result).toEqual([
      { address: 'x@y.com' },
      { address: 'z@w.com', name: 'Z' },
    ]);
  });
});

describe('applyRedirect', () => {
  function buildMail(overrides: Partial<OutboundMail> = {}): OutboundMail {
    return {
      publicId: 'id-1',
      from: { address: 'noreply@example.com' },
      to: [{ address: 'client@example.com' }],
      cc: [{ address: 'copie@example.com' }],
      bcc: [],
      subject: 'Votre facture',
      attachments: [],
      ...overrides,
    };
  }

  it('remplace tous les destinataires par les adresses de redirection', () => {
    const mail = buildMail();

    const redirected = applyRedirect(mail, [
      'test-hors-production@example.com',
    ]);

    expect(redirected.to).toEqual([
      { address: 'test-hors-production@example.com' },
    ]);
    expect(redirected.cc).toEqual([]);
    expect(redirected.bcc).toEqual([]);
  });

  it("prefixe l'objet avec les adresses d'origine entre crochets", () => {
    const mail = buildMail({
      to: [{ address: 'client@example.com' }],
      cc: [{ address: 'copie@example.com' }],
      bcc: [{ address: 'cachee@example.com' }],
    });

    const redirected = applyRedirect(mail, [
      'test-hors-production@example.com',
    ]);

    expect(redirected.subject).toBe(
      '[client@example.com, copie@example.com, cachee@example.com] Votre facture',
    );
  });

  it('ne modifie pas le mail original', () => {
    const mail = buildMail();

    applyRedirect(mail, ['test-hors-production@example.com']);

    expect(mail.to).toEqual([{ address: 'client@example.com' }]);
  });
});
