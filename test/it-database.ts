import * as sql from 'mssql';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} manquant dans .env.it`);
  }
  return value;
}

export async function connectItDatabase(): Promise<sql.ConnectionPool> {
  process.loadEnvFile('.env.it');

  return sql.connect({
    server: requireEnv('MAIL_IT_DB_HOST'),
    port: Number(requireEnv('MAIL_IT_DB_PORT')),
    user: requireEnv('MAIL_IT_DB_USER'),
    password: requireEnv('MAIL_IT_DB_PASSWORD'),
    database: requireEnv('MAIL_IT_DB_NAME'),
    options: { trustServerCertificate: true },
  });
}
