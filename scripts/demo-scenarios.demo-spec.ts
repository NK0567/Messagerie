/**
 * Point d'entree pour lancer un scenario de demonstration a la fois.
 *
 * Usage : pnpm demo -t "A1"
 * (le nom passe a -t doit correspondre au debut du titre du test ci-dessous)
 *
 * Ce fichier n'est pas un test au sens habituel : il ne verifie rien avec
 * expect(), il execute juste un scenario et affiche ce qu'il se passe dans
 * la console, pour le document de test par scenarios.
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sql from 'mssql';
import { connectDemoDatabase } from './demo-database.js';
import { runMailMigrations } from '../src/migrations/migration-runner.js';
import {
  a1CreerCompteSmtp,
  a2TesterCompte,
  a3ActiverCompte,
  a4TesterMauvaisMotDePasse,
  a5ActiverCompteNonTeste,
  b1EnvoyerMailSimple,
  b2EnvoyerAvecMemeCleIdempotence,
  b3EnvoyerVersAdresseSupprimee,
  b4EnvoyerHtmlAvecImageIntegree,
  buildDemoSystem,
  c1AjouterSuppression,
  c2AjouterSuppressionEnDouble,
  c3RetirerSuppression,
  d1EnvoyerLotDe50,
  d2SuivreProgressionEtEnvoyer,
  type DemoSystem,
  e1AnnulerMessageEnAttente,
  e2PanneMailpitPuisRelance,
  f1AucunCompteActif,
  f2SecretQuiExpireBientot,
  f3LimiteQuotidienneAtteinte,
  g1PurgerContenuVieuxMessage,
  g2PurgerVieuxMessageEtSonLot,
  h1LimiteDeDebit,
  h2BasculeDeCompteEnCours,
} from './demo-scenarios.js';

describe('Scenarios de demonstration @productive/mail', () => {
  let pool: sql.ConnectionPool;
  let storageDir: string;
  let system: DemoSystem;

  beforeAll(async () => {
    pool = await connectDemoDatabase();
    await runMailMigrations(pool);
    // Repertoire stable (pas mkdtemp) : les scenarios sont lances un par un et
    // doivent pouvoir relire une piece jointe enregistree lors d'un lancement
    // precedent, comme ils retrouvent le compte cree par A1 en base.
    storageDir = path.join(os.tmpdir(), 'mail-demo-storage');
    await fs.mkdir(storageDir, { recursive: true });
  });

  afterAll(async () => {
    await pool.close();
  });

  beforeEach(() => {
    system = buildDemoSystem(pool, storageDir);
  });

  afterEach(async () => {
    // mailService.send()/sendBatch() appellent dispatcher.wake(), qui demarre
    // le traitement de fond meme si le scenario n'a jamais appele start() :
    // sans cet arret systematique, le dispatcher continue de sonder la base
    // indefiniment une fois le test termine (process qui ne se ferme pas).
    await system.dispatcher.stop();
  });

  it('A1. Creer un compte SMTP de demonstration', async () => {
    await a1CreerCompteSmtp(system);
  });

  it('A2. Tester le compte', async () => {
    await a2TesterCompte(system);
  });

  it('A3. Activer le compte', async () => {
    await a3ActiverCompte(system);
  });

  it('A4. Alternatif : tester un compte avec un mauvais mot de passe', async () => {
    await a4TesterMauvaisMotDePasse(system);
  });

  it('A5. Alternatif : activer un compte jamais teste', async () => {
    await a5ActiverCompteNonTeste(system);
  });

  it('B1. Envoyer un mail simple avec piece jointe', async () => {
    await b1EnvoyerMailSimple(system);
  });

  it("B2. Envoyer deux fois avec la meme cle d'idempotence", async () => {
    await b2EnvoyerAvecMemeCleIdempotence(system);
  });

  it('B3. Alternatif : envoyer vers une adresse supprimee', async () => {
    await b3EnvoyerVersAdresseSupprimee(system);
  });

  it('B4. Mail HTML avec image integree et piece jointe', async () => {
    await b4EnvoyerHtmlAvecImageIntegree(system);
  });

  it('C1. Ajouter une adresse en liste de suppression', async () => {
    await c1AjouterSuppression(system);
  });

  it('C2. Alternatif : ajouter la meme adresse une deuxieme fois', async () => {
    await c2AjouterSuppressionEnDouble(system);
  });

  it('C3. Retirer la suppression', async () => {
    await c3RetirerSuppression(system);
  });

  it('D1. Envoyer un lot de 50 destinataires', async () => {
    await d1EnvoyerLotDe50(system);
  });

  it('D2. Suivre la progression du lot puis verifier son envoi complet', async () => {
    await d2SuivreProgressionEtEnvoyer(system);
  });

  it('E1. Annuler un message en attente', async () => {
    await e1AnnulerMessageEnAttente(system);
  });

  it('E2. Panne de Mailpit puis relance manuelle', async () => {
    await e2PanneMailpitPuisRelance(system);
  }, 60_000);

  it("F1. Aucun compte actif (alerte NO_ACTIVE_ACCOUNT)", async () => {
    await f1AucunCompteActif(system);
  });

  it('F2. Secret qui expire bientot (alerte SECRET_EXPIRING)', async () => {
    await f2SecretQuiExpireBientot(system);
  });

  it('F3. Limite quotidienne atteinte (alerte DAILY_LIMIT_REACHED)', async () => {
    await f3LimiteQuotidienneAtteinte(system);
  }, 20_000);

  it('G1. Purger le contenu d-un vieux message', async () => {
    await g1PurgerContenuVieuxMessage(system);
  });

  it('G2. Purger un vieux message et son lot', async () => {
    await g2PurgerVieuxMessageEtSonLot(system);
  });

  it('H1. Limite de debit sur un envoi groupe', async () => {
    await h1LimiteDeDebit(system);
  }, 35_000);

  it('H2. Bascule de compte actif en cours d-envoi groupe', async () => {
    await h2BasculeDeCompteEnCours(system);
  }, 35_000);
});
