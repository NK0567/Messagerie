import { runWithConcurrency } from './run-with-concurrency.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('runWithConcurrency', () => {
  it('traite tous les elements', async () => {
    const processed: number[] = [];

    await runWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
      processed.push(item);
      return Promise.resolve();
    });

    expect(processed.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('ne traite jamais plus de "concurrency" elements a la fois', async () => {
    let active = 0;
    let maxActive = 0;

    await runWithConcurrency([1, 2, 3, 4, 5, 6], 2, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(10);
      active -= 1;
    });

    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('ne fait rien pour une liste vide', async () => {
    const processed: number[] = [];

    await runWithConcurrency<number>([], 4, async (item) => {
      processed.push(item);
      return Promise.resolve();
    });

    expect(processed).toEqual([]);
  });

  it("n'utilise pas plus de travailleurs que d'elements", async () => {
    let concurrentCalls = 0;
    let maxConcurrentCalls = 0;

    await runWithConcurrency([1, 2], 10, async () => {
      concurrentCalls += 1;
      maxConcurrentCalls = Math.max(maxConcurrentCalls, concurrentCalls);
      await sleep(5);
      concurrentCalls -= 1;
    });

    expect(maxConcurrentCalls).toBeLessThanOrEqual(2);
  });
});
