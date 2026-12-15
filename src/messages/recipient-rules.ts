import type {
  MailAddress,
  OutboundMail,
} from '../transports/transport.types.js';

export function toMailAddress(input: string | MailAddress): MailAddress {
  return typeof input === 'string' ? { address: input } : input;
}

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

export function normalizeRecipients(
  addresses: Array<string | MailAddress>,
): MailAddress[] {
  const seen = new Set<string>();
  const result: MailAddress[] = [];
  for (const input of addresses) {
    const { address, name } = toMailAddress(input);
    const normalizedAddress = normalizeAddress(address);
    if (seen.has(normalizedAddress)) {
      continue;
    }
    seen.add(normalizedAddress);
    result.push(
      name
        ? { address: normalizedAddress, name }
        : { address: normalizedAddress },
    );
  }
  return result;
}

export function applyRedirect(
  mail: OutboundMail,
  redirectAllTo: string[],
): OutboundMail {
  const originalAddresses = [...mail.to, ...mail.cc, ...mail.bcc].map(
    (recipient) => recipient.address,
  );
  return {
    ...mail,
    to: redirectAllTo.map((address) => ({ address })),
    cc: [],
    bcc: [],
    subject: `[${originalAddresses.join(', ')}] ${mail.subject}`,
  };
}
