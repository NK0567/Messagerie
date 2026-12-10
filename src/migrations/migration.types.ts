export interface MailMigration {
  version: number;
  name: string;
  statements: string[];
}
