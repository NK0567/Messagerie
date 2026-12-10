import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { MAIL_OPTIONS } from '../mail.constants.js';
import { MailError } from '../mail.errors.js';
import type { ResolvedMailOptions } from '../mail-options.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export interface EncryptedSecret {
  cipher: Buffer;
  keyVersion: number;
}

@Injectable()
export class SecretCipher {
  constructor(
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  encrypt(plain: string): EncryptedSecret {
    const keyVersion = this.options.activeSecretKeyVersion;
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.key(keyVersion), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return {
      cipher: Buffer.concat([iv, data, cipher.getAuthTag()]),
      keyVersion,
    };
  }

  decrypt(secret: EncryptedSecret): string {
    const iv = secret.cipher.subarray(0, IV_LENGTH);
    const tag = secret.cipher.subarray(secret.cipher.length - TAG_LENGTH);
    const data = secret.cipher.subarray(
      IV_LENGTH,
      secret.cipher.length - TAG_LENGTH,
    );
    const decipher = createDecipheriv(
      ALGORITHM,
      this.key(secret.keyVersion),
      iv,
    );
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      'utf8',
    );
  }

  private key(version: number): Buffer {
    const key = this.options.secretKeys.get(version);
    if (!key) {
      throw new MailError(
        'mail.SECRET_KEY_UNKNOWN',
        `Secret key version ${version} missing`,
      );
    }
    return key;
  }
}
