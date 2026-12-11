import { Injectable } from '@nestjs/common';
import type {
  GraphSettings,
  ResolvedAccount,
} from '../accounts/account.types.js';
import {
  GraphApiError,
  classifyGraphThrown,
} from './graph-error-classifier.js';
import {
  buildFileAttachment,
  buildMessagePayload,
  buildSendMailBody,
} from './graph-payload.js';
import { GraphTokenCache } from './graph-token.cache.js';
import type {
  MailTransport,
  OutboundAttachment,
  OutboundMail,
  SendOutcome,
} from './transport.types.js';

const UPLOAD_SESSION_THRESHOLD_BYTES = 3 * 1024 * 1024;
const UPLOAD_CHUNK_SIZE_BYTES = 3_276_800;
const REQUEST_TIMEOUT_MS = 30_000;

@Injectable()
export class GraphTransport implements MailTransport {
  readonly type = 'MS_GRAPH' as const;

  constructor(private readonly tokenCache: GraphTokenCache) {}

  async send(
    mail: OutboundMail,
    account: ResolvedAccount,
  ): Promise<SendOutcome> {
    const settings = account.settings as GraphSettings;

    let token: string;
    try {
      token = await this.tokenCache.getToken(
        account.id,
        settings,
        account.secret ?? '',
      );
    } catch (error) {
      return classifyGraphThrown(error, 'TOKEN');
    }

    const totalBytes = mail.attachments.reduce(
      (sum, attachment) => sum + attachment.content.length,
      0,
    );
    const totalKb = totalBytes / 1024;

    if (totalKb <= settings.largeAttachmentThresholdKb) {
      try {
        return await this.sendSimple(mail, settings, token);
      } catch (error) {
        return classifyGraphThrown(error, 'SEND');
      }
    }

    return this.sendChunked(mail, settings, token);
  }

  async verify(account: ResolvedAccount): Promise<SendOutcome> {
    const settings = account.settings as GraphSettings;

    let token: string;
    try {
      token = await this.tokenCache.getToken(
        account.id,
        settings,
        account.secret ?? '',
      );
    } catch (error) {
      return classifyGraphThrown(error, 'TOKEN');
    }

    try {
      const response = await fetch(this.baseUrl(settings), {
        headers: this.headers(token),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new GraphApiError(await parseGraphApiError(response));
      }
      return { status: 'ACCEPTED', rejectedRecipients: [] };
    } catch (error) {
      return classifyGraphThrown(error, 'VERIFY');
    }
  }

  release(accountId: number): Promise<void> {
    this.tokenCache.invalidate(accountId);
    return Promise.resolve();
  }

  releaseAll(): Promise<void> {
    this.tokenCache.invalidateAll();
    return Promise.resolve();
  }

  private async sendSimple(
    mail: OutboundMail,
    settings: GraphSettings,
    token: string,
  ): Promise<SendOutcome> {
    const response = await fetch(`${this.baseUrl(settings)}/sendMail`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify(buildSendMailBody(mail, settings.saveToSentItems)),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 202) {
      return { status: 'ACCEPTED', rejectedRecipients: [] };
    }
    throw new GraphApiError(await parseGraphApiError(response));
  }

  private async sendChunked(
    mail: OutboundMail,
    settings: GraphSettings,
    token: string,
  ): Promise<SendOutcome> {
    let draftId: string;
    try {
      draftId = await this.createDraft(mail, settings, token);
    } catch (error) {
      return classifyGraphThrown(error, 'DRAFT');
    }

    try {
      for (const attachment of mail.attachments) {
        await this.uploadAttachment(draftId, attachment, settings, token);
      }
    } catch (error) {
      await this.deleteDraft(draftId, settings, token);
      return classifyGraphThrown(error, 'UPLOAD');
    }

    try {
      await this.sendDraft(draftId, settings, token);
    } catch (error) {
      return classifyGraphThrown(error, 'SEND');
    }

    return { status: 'ACCEPTED', rejectedRecipients: [] };
  }

  private async createDraft(
    mail: OutboundMail,
    settings: GraphSettings,
    token: string,
  ): Promise<string> {
    const response = await fetch(`${this.baseUrl(settings)}/messages`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify(
        buildMessagePayload(mail, { includeAttachments: false }),
      ),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new GraphApiError(await parseGraphApiError(response));
    }
    const body = (await response.json()) as { id: string };
    return body.id;
  }

  private async uploadAttachment(
    draftId: string,
    attachment: OutboundAttachment,
    settings: GraphSettings,
    token: string,
  ): Promise<void> {
    if (attachment.content.length < UPLOAD_SESSION_THRESHOLD_BYTES) {
      const response = await fetch(
        `${this.baseUrl(settings)}/messages/${draftId}/attachments`,
        {
          method: 'POST',
          headers: this.headers(token),
          body: JSON.stringify(buildFileAttachment(attachment)),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        throw new GraphApiError(await parseGraphApiError(response));
      }
      return;
    }

    const uploadUrl = await this.createUploadSession(
      draftId,
      attachment,
      settings,
      token,
    );
    const total = attachment.content.length;
    for (let start = 0; start < total; start += UPLOAD_CHUNK_SIZE_BYTES) {
      const end = Math.min(start + UPLOAD_CHUNK_SIZE_BYTES, total) - 1;
      const chunk = attachment.content.subarray(start, end + 1);
      const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(chunk.length),
        },
        body: Uint8Array.from(chunk),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new GraphApiError(await parseGraphApiError(response));
      }
    }
  }

  private async createUploadSession(
    draftId: string,
    attachment: OutboundAttachment,
    settings: GraphSettings,
    token: string,
  ): Promise<string> {
    const response = await fetch(
      `${this.baseUrl(settings)}/messages/${draftId}/attachments/createUploadSession`,
      {
        method: 'POST',
        headers: this.headers(token),
        body: JSON.stringify({
          AttachmentItem: {
            attachmentType: 'file',
            name: attachment.fileName,
            size: attachment.content.length,
            contentType: attachment.contentType,
            ...(attachment.contentId
              ? { isInline: true, contentId: attachment.contentId }
              : {}),
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      throw new GraphApiError(await parseGraphApiError(response));
    }
    const body = (await response.json()) as { uploadUrl: string };
    return body.uploadUrl;
  }

  private async sendDraft(
    draftId: string,
    settings: GraphSettings,
    token: string,
  ): Promise<void> {
    const response = await fetch(
      `${this.baseUrl(settings)}/messages/${draftId}/send`,
      {
        method: 'POST',
        headers: this.headers(token),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      throw new GraphApiError(await parseGraphApiError(response));
    }
  }

  private async deleteDraft(
    draftId: string,
    settings: GraphSettings,
    token: string,
  ): Promise<void> {
    try {
      await fetch(`${this.baseUrl(settings)}/messages/${draftId}`, {
        method: 'DELETE',
        headers: this.headers(token),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Le guide demande d'ignorer l'echec eventuel de la suppression du brouillon.
    }
  }

  private baseUrl(settings: GraphSettings): string {
    return `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(settings.mailbox)}`;
  }

  private headers(token: string): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
  }
}

async function parseGraphApiError(response: Response): Promise<{
  status: number;
  errorCode?: string;
  errorMessage?: string;
  retryAfterSeconds?: number;
}> {
  const retryAfterSeconds = parseRetryAfter(
    response.headers.get('retry-after'),
  );
  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string };
    };
    return {
      status: response.status,
      errorCode: body.error?.code,
      errorMessage: body.error?.message,
      retryAfterSeconds,
    };
  } catch {
    return { status: response.status, retryAfterSeconds };
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds : undefined;
}
