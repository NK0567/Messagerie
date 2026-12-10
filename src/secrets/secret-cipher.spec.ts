import type { ResolvedMailOptions } from '../mail-options.js';
import { MailError } from '../mail.errors.js';
import { SecretCipher } from './secret-cipher.js';

const KEY_1 = Buffer.alloc(32, 1);
const KEY_2 = Buffer.alloc(32, 2);

function cipherWithOptions(
  overrides: Partial<ResolvedMailOptions>,
): SecretCipher {
  return new SecretCipher({
    secretKeys: new Map([[1, KEY_1]]),
    activeSecretKeyVersion: 1,
    ...overrides,
  } as ResolvedMailOptions);
}

describe('SecretCipher', () => {
  it("redonne le texte d'origine apres un chiffrement puis dechiffrement, y compris avec des accents", () => {
    const cipher = cipherWithOptions({});
    const plain = 'mot de passe avec des accents : été, à côté, naïve';

    expect(cipher.decrypt(cipher.encrypt(plain))).toBe(plain);
  });

  it('donne deux resultats differents pour deux chiffrements du meme texte', () => {
    const cipher = cipherWithOptions({});
    const plain = 'mot-de-passe-secret';

    const first = cipher.encrypt(plain);
    const second = cipher.encrypt(plain);

    expect(first.cipher.equals(second.cipher)).toBe(false);
  });

  it('echoue au dechiffrement si un octet du texte chiffre est modifie', () => {
    const cipher = cipherWithOptions({});
    const encrypted = cipher.encrypt('mot-de-passe-secret');
    const tampered = Buffer.from(encrypted.cipher);
    tampered[tampered.length - 1] ^= 0xff;

    expect(() =>
      cipher.decrypt({ cipher: tampered, keyVersion: encrypted.keyVersion }),
    ).toThrow();
  });

  it('dechiffre encore un secret chiffre avec la version 1 quand la version active passe a 2', () => {
    const cipher = cipherWithOptions({});
    const encrypted = cipher.encrypt('mot-de-passe-secret');

    const cipherWithBothKeys = cipherWithOptions({
      secretKeys: new Map([
        [1, KEY_1],
        [2, KEY_2],
      ]),
      activeSecretKeyVersion: 2,
    });

    expect(cipherWithBothKeys.decrypt(encrypted)).toBe('mot-de-passe-secret');
  });

  it('leve mail.SECRET_KEY_UNKNOWN si la version demandee est absente', () => {
    const cipher = cipherWithOptions({});

    expect(() =>
      cipher.decrypt({ cipher: Buffer.alloc(0), keyVersion: 99 }),
    ).toThrow(MailError);
  });
});
