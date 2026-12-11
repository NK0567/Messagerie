import type {
  GraphSettings,
  ResolvedAccount,
} from '../accounts/account.types.js';
import { GraphTokenCache } from './graph-token.cache.js';
import { GraphTransport } from './graph.transport.js';
import type { OutboundMail } from './transport.types.js';

function jsonResponse(
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

function mockFetchSequence(responses: Array<() => Response>): jest.SpyInstance {
  const spy = jest.spyOn(global, 'fetch');
  for (const response of responses) {
    spy.mockImplementationOnce(() => Promise.resolve(response()));
  }
  return spy;
}

function fetchCalls(): Array<Parameters<typeof fetch>> {
  return jest.mocked(global.fetch).mock.calls;
}

function urlOf([input]: Parameters<typeof fetch>): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function buildAccount(
  id: number,
  overrides: Partial<GraphSettings> = {},
): ResolvedAccount {
  return {
    id,
    code: `GRAPH_${id}`,
    providerType: 'MS_GRAPH',
    settings: {
      tenantId: 'tenant-1',
      clientId: 'client-1',
      mailbox: 'buzz@example.com',
      saveToSentItems: true,
      largeAttachmentThresholdKb: 3000,
      ...overrides,
    },
    fromAddress: 'buzz@example.com',
    fromName: null,
    replyToAddress: null,
    secret: 'client-secret-value',
  };
}

function buildMail(overrides: Partial<OutboundMail> = {}): OutboundMail {
  return {
    publicId: 'id-1',
    from: { address: 'buzz@example.com' },
    to: [{ address: 'destinataire@example.com' }],
    cc: [],
    bcc: [],
    subject: 'Sujet du message',
    html: '<p>Bonjour</p>',
    attachments: [],
    ...overrides,
  };
}

const TOKEN_RESPONSE = () =>
  jsonResponse(200, { access_token: 'token-abc', expires_in: 3600 });

describe('GraphTransport', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('met le jeton en cache : un seul appel de jeton pour deux envois', async () => {
    mockFetchSequence([
      TOKEN_RESPONSE,
      () => emptyResponse(202),
      () => emptyResponse(202),
    ]);
    const transport = new GraphTransport(new GraphTokenCache());
    const account = buildAccount(1);

    await transport.send(buildMail(), account);
    await transport.send(buildMail(), account);

    expect(global.fetch).toHaveBeenCalledTimes(3);
    const tokenCalls = fetchCalls().filter((call) =>
      urlOf(call).includes('/oauth2/v2.0/token'),
    );
    expect(tokenCalls).toHaveLength(1);
  });

  it('envoie par la methode simple sous le seuil', async () => {
    mockFetchSequence([TOKEN_RESPONSE, () => emptyResponse(202)]);
    const transport = new GraphTransport(new GraphTokenCache());

    const outcome = await transport.send(buildMail(), buildAccount(2));

    expect(outcome.status).toBe('ACCEPTED');
    const calls = fetchCalls();
    expect(urlOf(calls[1])).toContain('/sendMail');
    expect(calls[1][1]?.method).toBe('POST');
  });

  it('envoie par la methode par morceaux au-dessus du seuil, dans le bon ordre, sans Authorization sur uploadUrl', async () => {
    const attachmentSize = 4_000_000;
    const uploadUrl = 'https://upload.example.com/session-xyz';

    mockFetchSequence([
      TOKEN_RESPONSE,
      () => jsonResponse(201, { id: 'draft-1' }),
      () => jsonResponse(200, { uploadUrl }),
      () => emptyResponse(200),
      () => emptyResponse(200),
      () => emptyResponse(202),
    ]);
    const transport = new GraphTransport(new GraphTokenCache());
    const mail = buildMail({
      attachments: [
        {
          fileName: 'gros-fichier.pdf',
          contentType: 'application/pdf',
          content: Buffer.alloc(attachmentSize, 1),
        },
      ],
    });

    const outcome = await transport.send(
      mail,
      buildAccount(3, { largeAttachmentThresholdKb: 0 }),
    );

    expect(outcome.status).toBe('ACCEPTED');
    const calls = fetchCalls();
    expect(calls).toHaveLength(6);
    expect(urlOf(calls[0])).toContain('/oauth2/v2.0/token');
    expect(urlOf(calls[1])).toContain('/messages');
    expect(urlOf(calls[2])).toContain(
      '/messages/draft-1/attachments/createUploadSession',
    );
    expect(calls[3][0]).toBe(uploadUrl);
    expect(calls[4][0]).toBe(uploadUrl);
    expect(urlOf(calls[5])).toContain('/messages/draft-1/send');

    const chunk1Headers = calls[3][1]?.headers as Record<string, string>;
    const chunk2Headers = calls[4][1]?.headers as Record<string, string>;
    expect(chunk1Headers['Content-Range']).toBe('bytes 0-3276799/4000000');
    expect(chunk2Headers['Content-Range']).toBe(
      'bytes 3276800-3999999/4000000',
    );
    expect(chunk1Headers).not.toHaveProperty('Authorization');
    expect(chunk2Headers).not.toHaveProperty('Authorization');
  });

  it('supprime le brouillon quand le televersement echoue', async () => {
    mockFetchSequence([
      TOKEN_RESPONSE,
      () => jsonResponse(201, { id: 'draft-2' }),
      () =>
        jsonResponse(400, {
          error: { code: 'ErrorAttachmentSizeLimitExceeded' },
        }),
      () => emptyResponse(204),
    ]);
    const transport = new GraphTransport(new GraphTokenCache());
    const mail = buildMail({
      attachments: [
        {
          fileName: 'piece.pdf',
          contentType: 'application/pdf',
          content: Buffer.alloc(1000, 1),
        },
      ],
    });

    const outcome = await transport.send(
      mail,
      buildAccount(4, { largeAttachmentThresholdKb: 0 }),
    );

    expect(outcome.status).toBe('FAILED');
    const calls = fetchCalls();
    expect(calls).toHaveLength(4);
    expect(urlOf(calls[3])).toContain('/messages/draft-2');
    expect(calls[3][1]?.method).toBe('DELETE');
  });

  it('verify appelle GET /users/{mailbox} apres avoir obtenu un jeton', async () => {
    mockFetchSequence([
      TOKEN_RESPONSE,
      () => jsonResponse(200, { id: 'buzz@example.com' }),
    ]);
    const transport = new GraphTransport(new GraphTokenCache());

    const outcome = await transport.verify(buildAccount(5));

    expect(outcome.status).toBe('ACCEPTED');
  });

  it('release invalide le jeton du compte', async () => {
    const tokenCache = new GraphTokenCache();
    const invalidateSpy = jest.spyOn(tokenCache, 'invalidate');
    const transport = new GraphTransport(tokenCache);

    await transport.release(7);

    expect(invalidateSpy).toHaveBeenCalledWith(7);
  });
});
