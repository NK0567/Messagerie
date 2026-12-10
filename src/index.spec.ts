import * as mailPackage from './index.js';

describe('index', () => {
  it('charge le module sans erreur', () => {
    expect(mailPackage).toBeDefined();
  });
});
