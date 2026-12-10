import { Injectable } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import type {
  ResolvedAccount,
  SmtpSettings,
} from '../accounts/account.types.js';
import { classifySmtpError } from './smtp-error-classifier.js';
import type {
  MailAddress,
  MailTransport,
  OutboundMail,
  SendOutcome,
} from './transport.types.js';

type Transporter = nodemailer.Transporter<SMTPTransport.SentMessageInfo>;

@Injectable()
export class SmtpTransport implements MailTransport {
  readonly type = 'SMTP' as const;
  private readonly transporters = new Map<number, Transporter>();

  async send(
    mail: OutboundMail,
    account: ResolvedAccount,
  ): Promise<SendOutcome> {
    try {
      const transporter = this.getTransporter(account);
      const info = await transporter.sendMail({
        from: formatAddress(mail.from),
        to: mail.to.map(formatAddress),
        cc: mail.cc.map(formatAddress),
        bcc: mail.bcc.map(formatAddress),
        replyTo: mail.replyTo,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        attachments: mail.attachments.map((attachment) => ({
          filename: attachment.fileName,
          content: attachment.content,
          contentType: attachment.contentType,
          cid: attachment.contentId,
        })),
      });
      return {
        status: 'ACCEPTED',
        providerMessageId: info.messageId,
        rejectedRecipients: toRejectedRecipients(info.rejected),
      };
    } catch (error) {
      return classifySmtpError(error);
    }
  }

  async verify(account: ResolvedAccount): Promise<SendOutcome> {
    try {
      const transporter = this.getTransporter(account);
      await transporter.verify();
      return { status: 'ACCEPTED', rejectedRecipients: [] };
    } catch (error) {
      return classifySmtpError(error);
    }
  }

  release(accountId: number): Promise<void> {
    const transporter = this.transporters.get(accountId);
    if (transporter) {
      transporter.close();
      this.transporters.delete(accountId);
    }
    return Promise.resolve();
  }

  releaseAll(): Promise<void> {
    for (const transporter of this.transporters.values()) {
      transporter.close();
    }
    this.transporters.clear();
    return Promise.resolve();
  }

  private getTransporter(account: ResolvedAccount): Transporter {
    const existing = this.transporters.get(account.id);
    if (existing) {
      return existing;
    }
    const settings = account.settings as SmtpSettings;
    const transporter = nodemailer.createTransport({
      host: settings.host,
      port: settings.port,
      pool: true,
      maxConnections: settings.pool.maxConnections,
      maxMessages: settings.pool.maxMessages,
      secure: settings.security === 'TLS',
      requireTLS: settings.security === 'STARTTLS',
      ignoreTLS: settings.security === 'NONE',
      auth:
        settings.authType === 'LOGIN'
          ? { user: settings.username, pass: account.secret }
          : undefined,
      tls: { rejectUnauthorized: settings.rejectUnauthorized },
      connectionTimeout: settings.connectionTimeoutMs,
    });
    this.transporters.set(account.id, transporter);
    return transporter;
  }
}

function formatAddress(address: MailAddress): string {
  return address.name
    ? `"${address.name}" <${address.address}>`
    : address.address;
}

function toRejectedRecipients(
  rejected: Array<string | { address: string }>,
): string[] {
  return rejected.map((entry) =>
    typeof entry === 'string' ? entry : entry.address,
  );
}
