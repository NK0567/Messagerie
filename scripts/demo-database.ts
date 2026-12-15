/**
 * Base dediee aux scenarios de demonstration, separee de productive_mail_it
 * (celle de pnpm test:it, qui est recreee a chaque lancement par
 * test/it-global-setup.ts). Les scenarios de demonstration sont lances un
 * par un et doivent retrouver l'etat laisse par le scenario precedent : on
 * ne peut donc pas partager une base que les tests automatises vident.
 *
 * Se connecte au meme serveur SQL Server que .env.it (meme docker-compose).
 */
import * as sql from 'mssql';
import { requireEnv } from './demo-scenarios.js';

export const DEMO_DB_NAME = 'productive_mail_demo';

export async function connectDemoDatabase(): Promise<sql.ConnectionPool> {
  return sql.connect({
    server: requireEnv('MAIL_IT_DB_HOST'),
    port: Number(requireEnv('MAIL_IT_DB_PORT')),
    user: requireEnv('MAIL_IT_DB_USER'),
    password: requireEnv('MAIL_IT_DB_PASSWORD'),
    database: DEMO_DB_NAME,
    options: { trustServerCertificate: true },
  });
}
