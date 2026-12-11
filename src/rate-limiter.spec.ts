import { bulkCapacity, nonBulkCapacity } from './rate-limiter.js';
import type { AccountLimits, AccountUsage } from './rate-limiter.js';

const MAX_CLAIM = 50;

describe('nonBulkCapacity / bulkCapacity', () => {
  it.each<
    [
      string,
      number | null,
      number | null,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
  >([
    ['debut de minute, rien envoye', 25, 9500, 80, 0, 0, 0, 25, 20],
    ['3 messages deja envoyes cette minute', 25, 9500, 80, 3, 0, 0, 22, 20],
    [
      'minute presque epuisee, dont 20 groupes, et 100 destinataires sur 24h',
      25,
      9500,
      80,
      20,
      20,
      100,
      5,
      0,
    ],
    ['limite journaliere presque atteinte', 25, 9500, 80, 0, 0, 9498, 2, 2],
    ['aucune limite definie', null, null, 80, 0, 0, 0, 50, 50],
    ['minute depassee (envoi concurrent)', 25, 9500, 80, 30, 10, 0, 0, 0],
  ])(
    '%s',
    (
      _description,
      maxMessagesPerMinute,
      maxRecipientsPerDay,
      bulkSharePercent,
      lastMinuteTotal,
      lastMinuteBulk,
      last24hRecipients,
      expectedNonBulk,
      expectedBulk,
    ) => {
      const limits: AccountLimits = {
        maxMessagesPerMinute,
        maxRecipientsPerDay,
      };
      const usage: AccountUsage = {
        lastMinuteTotal,
        lastMinuteBulk,
        last24hRecipients,
      };

      expect(nonBulkCapacity(limits, usage, MAX_CLAIM)).toBe(expectedNonBulk);
      expect(bulkCapacity(limits, usage, bulkSharePercent, MAX_CLAIM, 0)).toBe(
        expectedBulk,
      );
    },
  );

  it('ne renvoie jamais un resultat negatif', () => {
    const limits: AccountLimits = {
      maxMessagesPerMinute: 10,
      maxRecipientsPerDay: 10,
    };
    const usage: AccountUsage = {
      lastMinuteTotal: 100,
      lastMinuteBulk: 100,
      last24hRecipients: 100,
    };

    expect(nonBulkCapacity(limits, usage, MAX_CLAIM)).toBe(0);
    expect(bulkCapacity(limits, usage, 80, MAX_CLAIM, 0)).toBe(0);
  });

  it('bulkCapacity tient compte du nombre de places deja prises par les non-groupes', () => {
    const limits: AccountLimits = {
      maxMessagesPerMinute: 25,
      maxRecipientsPerDay: 9500,
    };
    const usage: AccountUsage = {
      lastMinuteTotal: 0,
      lastMinuteBulk: 0,
      last24hRecipients: 0,
    };

    expect(bulkCapacity(limits, usage, 80, MAX_CLAIM, 10)).toBe(15);
  });
});
