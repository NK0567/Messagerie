/**
 * Contrairement a test/it-global-setup.ts, celui-ci ne recree jamais la
 * base si elle existe deja : les scenarios de demonstration sont lances un
 * par un, et doivent retrouver l'etat laisse par le scenario precedent (le
 * compte cree en A1, etc.). On la cree seulement si elle n'existe pas.
 *
 * Volontairement autonome (pas d'import de fichier voisin) : Jest ne fait
 * pas passer globalSetup par le moduleNameMapper du reste de la config.
 */
import * as sql from 'mssql';

export const DEMO_DB_NAME = 'productive_mail_demo';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} manquant dans .env.it`);
  }
  return value;
}

export default async function globalSetup(): Promise<void> {
  process.loadEnvFile('.env.it');

  const pool = await sql.connect({
    server: requireEnv('MAIL_IT_DB_HOST'),
    port: Number(requireEnv('MAIL_IT_DB_PORT')),
    user: requireEnv('MAIL_IT_DB_USER'),
    password: requireEnv('MAIL_IT_DB_PASSWORD'),
    database: 'master',
    options: { trustServerCertificate: true },
  });

  await pool.request().query(`
    IF DB_ID('${DEMO_DB_NAME}') IS NULL
    BEGIN
      CREATE DATABASE [${DEMO_DB_NAME}];
    END
  `);

  await pool.close();
}
