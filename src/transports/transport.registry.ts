import { Injectable } from '@nestjs/common';
import type { ProviderType } from '../accounts/account.types.js';
import type { MailTransport } from './transport.types.js';

export interface RegisterableMailTransport extends MailTransport {
  releaseAll(): Promise<void>;
}

@Injectable()
export class TransportRegistry {
  private readonly transports = new Map<
    ProviderType,
    RegisterableMailTransport
  >();

  register(transport: RegisterableMailTransport): void {
    this.transports.set(transport.type, transport);
  }

  get(type: ProviderType): MailTransport {
    const transport = this.transports.get(type);
    if (!transport) {
      throw new Error(`Aucun adaptateur enregistre pour le type ${type}.`);
    }
    return transport;
  }

  async releaseAll(): Promise<void> {
    await Promise.all(
      [...this.transports.values()].map((transport) => transport.releaseAll()),
    );
  }
}
