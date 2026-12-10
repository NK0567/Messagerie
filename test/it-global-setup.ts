import * as sql from 'mssql';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} manquant dans .env.it`);
  }
  return value;
}

export default async function globalSetup(): Promise<void> {
  process.loadEnvFile('.env.it');

  const databaseName = requireEnv('MAIL_IT_DB_NAME');
  if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
    throw new Error('MAIL_IT_DB_NAME contient des caracteres non autorises');
  }

  const pool = await sql.connect({
    server: requireEnv('MAIL_IT_DB_HOST'),
    port: Number(requireEnv('MAIL_IT_DB_PORT')),
    user: requireEnv('MAIL_IT_DB_USER'),
    password: requireEnv('MAIL_IT_DB_PASSWORD'),
    database: 'master',
    options: { trustServerCertificate: true },
  });

  await pool.request().query(`
    IF DB_ID('${databaseName}') IS NOT NULL
    BEGIN
      ALTER DATABASE [${databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
      DROP DATABASE [${databaseName}];
    END
  `);
  await pool.request().query(`CREATE DATABASE [${databaseName}]`);

  await pool.close();
}
