/**
 * Row 629: the card-company settlement file reader. Every file here is made up; the column names are assumptions until one real
 * file has been read, which is why `verified` must stay false (the import route is behind a super-admin switch).
 */
import { describe, expect, it } from 'vitest';
import {
  parseSettlementFile,
  SETTLEMENT_FORMATS,
  SettlementFileError,
} from '@api/lib/accounting/gateway-settlement-parser';

const NOW = new Date('2026-12-20T10:00:00Z');
const HEAD =
  'Settlement ID,Settlement Date,Merchant Order ID,Transaction ID,Type,Amount,Fees,VAT,Net,Currency';
const read = (rows: string[], head = HEAD) =>
  parseSettlementFile([head, ...rows].join('\n'), 'kashier', NOW);
const one = (row: string, head = HEAD) => read([row], head).payouts[0].lines[0];

describe('settlement file reader', () => {
  it('no format may claim to be proven before a real file was read', () => {
    expect(Object.values(SETTLEMENT_FORMATS).map(f => f.verified)).toEqual([false]);
  });

  it('reads piastres, keeps both references, and adds the VAT on the fee to the fee', () => {
    const { payouts, format, verified } = read([
      'S1,2026-12-01,ORD-1,TX-1,Payment,"1,000.00",27.50,3.85,968.65,EGP',
      'S1,2026-12-01,ORD-2,TX-2,Refund,-200.00,0,0,-200.00,EGP',
      'S2,2026-12-02,ORD-3,TX-3,Payment,50,1,0,49,EGP',
    ]);
    expect([format, verified]).toEqual(['kashier-assumed-1', false]);
    expect(payouts.map(p => [p.payoutRef, p.lines.length, p.currency])).toEqual([
      ['S1', 2, 'EGP'],
      ['S2', 1, 'EGP'],
    ]);
    expect(payouts[0].lines[0]).toEqual({
      lineNo: 1,
      kind: 'sale',
      orderRef: 'ORD-1',
      transactionRef: 'TX-1',
      gross: 100_000,
      fee: 3_135,
      net: 96_865,
    });
    expect(payouts[0].lines[1]).toMatchObject({ kind: 'refund', gross: -20_000, net: -20_000 });
    // midnight in Cairo (winter time)
    expect(payouts[0].payoutDate.toISOString()).toBe('2026-11-30T22:00:00.000Z');
  });

  it.each(['Refund', 'Chargeback', 'Carry over', 'Fee'])(
    '%s printed as a positive number: held when the file states no total, else read as money taken and proven by the total',
    type => {
      const row = `S1,2026-12-01,O,T,${type},200,0,0,200,EGP`;
      expect(one(row)).toMatchObject({ kind: 'unreadable', problem: 'sign_unclear' });
      const [p] = read([`${row},-200`], `${HEAD},Settlement Total`).payouts;
      expect(p.lines[0]).toMatchObject({ gross: -20_000, net: -20_000 });
      expect(p.lines[0].problem).toBeUndefined();
      expect(p.reportedNet).toBe(-20_000);
      // the amount only in the net column is the same guess
      expect(one(`S1,2026-12-01,O,T,${type},,0,0,200,EGP`)).toMatchObject({
        problem: 'sign_unclear',
      });
    }
  );

  it('a negative amount, or a negative net beside a positive amount, is clear without a total', () => {
    for (const cells of ['-200,0,0,-200', '200,0,0,-200'])
      expect(one(`S1,2026-12-01,O,T,Chargeback,${cells},EGP`)).toMatchObject({
        kind: 'chargeback',
        gross: -20_000,
        net: -20_000,
      });
  });

  it('fills the one amount that is missing', () => {
    expect(one('S1,2026-12-01,O,T,Payment,100,3,,,EGP')).toMatchObject({ fee: 300, net: 9_700 });
    expect(one('S1,2026-12-01,O,T,Payment,100,,,97,EGP')).toMatchObject({ fee: 300, net: 9_700 });
    expect(one('S1,2026-12-01,O,T,Payment,,3,,97,EGP')).toMatchObject({ gross: 10_000 });
  });

  it.each([
    ['bad_amount', 'S1,2026-12-01,O,T,Payment,abc,3,0,97,EGP'],
    ['bad_amount', 'S1,2026-12-01,O,T,Payment,"1,50",0,0,1,EGP'],
    ['bad_amount', 'S1,2026-12-01,O,T,Payment,1.999,0,0,1,EGP'],
    ['bad_amount', 'S1,2026-12-01,O,T,Payment,99999999999,0,0,1,EGP'],
    ['amounts_disagree', 'S1,2026-12-01,O,T,Payment,100,3,0,98,EGP'],
    ['no_amount', 'S1,2026-12-01,O,T,Payment,,3,,,EGP'],
    ['bad_date', 'S1,05/06/2026,O,T,Payment,100,3,0,97,EGP'],
    ['bad_date', 'S1,2026-02-30,O,T,Payment,100,3,0,97,EGP'],
    ['no_payout_reference', ',2026-12-01,O,T,Payment,100,3,0,97,EGP'],
    ['reference_too_long', `S1,2026-12-01,${'x'.repeat(129)},T,Payment,100,3,0,97,EGP`],
  ])('%s: the row is kept and marked, never dropped or guessed', (problem, row) => {
    expect(one(row)).toMatchObject({ kind: 'unreadable', problem, lineNo: 1 });
  });

  it('a type it does not know is `unknown`, with its amounts', () => {
    expect(one('S1,2026-12-01,O,T,Rolling reserve,-10,0,0,-10,EGP')).toMatchObject({
      kind: 'unknown',
      gross: -1_000,
    });
  });

  it('every row of the file comes back exactly once', () => {
    const rows = ['S1', 'S2', '', 'S1', 'S3'].map(
      (s, i) => `${s},2026-12-0${(i % 3) + 1},O${i},T${i},Payment,${i === 2 ? 'x' : i},0,0,${i},EGP`
    );
    const nos = read(rows).payouts.flatMap(p => p.lines.map(l => l.lineNo));
    expect(nos.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('one payout with two dates, two currencies or two totals is not half believed', () => {
    const dates = read([
      'S1,2026-12-01,O,T,Payment,1,0,0,1,EGP',
      'S1,2026-12-02,O,T,Payment,1,0,0,1,EGP',
    ]).payouts[0];
    expect(dates.lines[1]).toMatchObject({ problem: 'two_dates_in_one_payout' });
    expect(
      read(['S1,2026-12-01,O,T,Payment,1,0,0,1,EGP', 'S1,2026-12-01,O,T,Payment,1,0,0,1,USD'])
        .payouts[0].currency
    ).toBe('MIXED');
    const head = `${HEAD},Settlement Total`;
    const totals = read(
      ['S1,2026-12-01,O,T,Payment,1,0,0,1,EGP,2', 'S1,2026-12-01,O,T,Payment,1,0,0,1,EGP,3'],
      head
    ).payouts[0];
    expect(totals.lines[0]).toMatchObject({ problem: 'two_totals_in_one_payout' });
    expect(totals.reportedNet).toBeNull();
    expect(read(['S1,2026-12-01,O,T,Payment,1,0,0,1,EGP,1'], head).payouts[0].reportedNet).toBe(
      100
    );
  });

  it('the content hash ignores row order and sees any changed cell, also in a column that is not read', () => {
    const head = `${HEAD},Note`;
    const a = 'S1,2026-12-01,O1,T1,Payment,1,0,0,1,EGP,';
    const b = 'S1,2026-12-01,O2,T2,Payment,2,0,0,2,EGP,';
    const h = (rows: string[]) => read(rows, head).payouts[0].contentHash;
    expect(h([a, b])).toBe(h([b, a]));
    expect(h([a, b])).not.toBe(h([a, `${b}held back`]));
    expect(h([a, a])).not.toBe(h([a]));
  });

  it('no payout reference column: one payout per day, so a changed file for that day is a conflict and not a second deposit', () => {
    const head = 'Payout Date,Order ID,Amount,Fee';
    const first = read(['2026-12-01,O1,10,1', '2026-12-02,O2,10,1'], head);
    expect(first.payouts.map(p => p.payoutRef)).toEqual(['day:2026-12-01', 'day:2026-12-02']);
    expect(read(['2026-12-01,O1,11,1'], head).payouts[0].payoutRef).toBe('day:2026-12-01');
  });

  it('a `_piastres` column is whole piastres', () => {
    const head = 'Payout ID,Payout Date,Order ID,Amount_Piastres,Fee_Piastres';
    expect(one('S1,2026-12-01,O,10000,300', head)).toMatchObject({ gross: 10_000, net: 9_700 });
    expect(one('S1,2026-12-01,O,100.5,3', head)).toMatchObject({ problem: 'bad_amount' });
  });

  it('refuses a file it cannot recognise instead of guessing', () => {
    const code = (text: string) => {
      try {
        parseSettlementFile(text, 'kashier', NOW);
      } catch (e) {
        return (e as SettlementFileError).code;
      }
      return null;
    };
    expect(code('a,b\n1,2')).toBe('UNKNOWN_COLUMNS');
    expect(code(HEAD)).toBe('EMPTY_FILE');
    expect(
      code([HEAD, ...Array(5001).fill('S,2026-12-01,O,T,Payment,1,0,0,1,EGP')].join('\n'))
    ).toBe('TOO_MANY_LINES');
  });
});
