import type { MailMigration } from './migration.types.js';
import { migration0001 } from './0001-initial-schema.js';

export const MAIL_MIGRATIONS: MailMigration[] = [migration0001];
