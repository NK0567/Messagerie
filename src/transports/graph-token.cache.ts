import { Injectable } from '@nestjs/common';
import type { GraphSettings } from '../accounts/account.types.js';
import { GraphApiError } from './graph-error-classifier.js';

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const EXPIRY_MARGIN_SECONDS = 60;

@Injectable()
export class GraphTokenCache {
  private readonly tokens = new Map<number, CachedToken>();

  async getToken(
    accountId: number,
    settings: GraphSettings,
    clientSecret: string,
  ): Promise<string> {
    const cached = this.tokens.get(accountId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.accessToken;
    }
    const token = await this.fetchToken(settings, clientSecret);
    this.tokens.set(accountId, token);
    return token.accessToken;
  }

  invalidate(accountId: number): void {
    this.tokens.delete(accountId);
  }

  invalidateAll(): void {
    this.tokens.clear();
  }

  private async fetchToken(
    settings: GraphSettings,
    clientSecret: string,
  ): Promise<CachedToken> {
    const body = new URLSearchParams({
      client_id: settings.clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
      scope: 'https://graph.microsoft.com/.default',
    });

    const response = await fetch(
      `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(30_000),
      },
    );

    if (!response.ok) {
      throw new GraphApiError(await parseTokenError(response));
    }

    const payload = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    return {
      accessToken: payload.access_token,
      expiresAt:
        Date.now() + (payload.expires_in - EXPIRY_MARGIN_SECONDS) * 1000,
    };
  }
}

async function parseTokenError(
  response: Response,
): Promise<{ status: number; errorCode?: string; errorMessage?: string }> {
  try {
    const body = (await response.json()) as {
      error?: string;
      error_description?: string;
    };
    return {
      status: response.status,
      errorCode: body.error,
      errorMessage: body.error_description,
    };
  } catch {
    return { status: response.status };
  }
}
