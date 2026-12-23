// Row 629, journal shape A with no database: one card payout is ONE balanced entry whatever is in it. The matching, the caps and
// the undo are proven on workerd (apps/api/workers-do/gateway-payout.test.ts).
import { describe, expect, it } from 'vitest';
import {
  buildGatewayPayoutEntry,
  GATEWAY_LINE_KINDS,
  type GatewayEntryLine,
} from '../src/do/gateway-payouts';

let n = 0;
const line = (kind: GatewayEntryLine['kind'], gross: number, fee = 0, applied = 0) => ({
  lineId: `l${++n}`,
  kind,
  gross,
  fee,
  applied,
});
/** debit minus credit per account */
const net = (p: ReturnType<typeof buildGatewayPayoutEntry>) => {
  const out: Record<string, number> = {};
  for (const l of p.lines) out[l.account] = (out[l.account] ?? 0) + l.debit - l.credit;
  return out;
};

describe('card payout entry, pure shape', () => {
  it('bank + fees against clearing for matched sales', () => {
    const p = buildGatewayPayoutEntry([line('sale', 100_000, 3_050, 100_000)]);
    expect(net(p)).toEqual({ bank: 96_950, fees: 3_050, clearing: -100_000 });
  });

  it('a matched refund puts clearing back; an unmatched one waits on the debit side, a surplus sale on the credit side', () => {
    const p = buildGatewayPayoutEntry([
      line('sale', 100_000, 0, 70_000),
      line('refund', -20_000, 0, 20_000),
      line('chargeback', -5_000, 0, 0),
    ]);
    expect(net(p)).toEqual({ bank: 75_000, clearing: -50_000, unapplied: -25_000 });
    // both sides are told apart: a net 25_000 would hide the chargeback
    expect(p).toMatchObject({ unappliedCredit: 30_000, unappliedDebit: 5_000 });
  });

  it('a fee row counts the same in either column, and a fee given back is a credit', () => {
    const a = buildGatewayPayoutEntry([line('sale', 1_000, 0, 1_000), line('fee', 0, 100)]);
    const b = buildGatewayPayoutEntry([line('sale', 1_000, 0, 1_000), line('fee', -100, 0)]);
    expect(net(a)).toEqual({ bank: 900, fees: 100, clearing: -1_000 });
    expect(net(b)).toEqual(net(a));
    expect(net(buildGatewayPayoutEntry([line('fee', 0, -40)]))).toEqual({ bank: 40, fees: -40 });
  });

  it('a payout below zero gives the bank no line, and the next one brings 2170 back to 0', () => {
    const first = buildGatewayPayoutEntry([
      line('sale', 30_000, 2_000, 30_000),
      line('refund', -100_000, 0, 100_000),
    ]);
    expect(first.net).toBe(-72_000);
    expect(net(first)).toEqual({ fees: 2_000, clearing: 70_000, unapplied: -72_000 });
    const next = buildGatewayPayoutEntry([
      line('sale', 200_000, 5_000, 200_000),
      line('carry_over', -72_000),
    ]);
    expect(net(next)).toEqual({
      bank: 123_000,
      fees: 5_000,
      clearing: -200_000,
      unapplied: 72_000,
    });
    // it is not a chargeback
    expect(next.unappliedDebit).toBe(0);
  });

  it('net 0 has no bank line; all zero has no lines and does not throw', () => {
    const p = buildGatewayPayoutEntry([line('sale', 500, 500, 500)]);
    expect(p.lines.some(l => l.account === 'bank')).toBe(false);
    expect(buildGatewayPayoutEntry([line('sale', 0)]).lines).toEqual([]);
  });

  it('a caller that applies too much cannot unbalance it, and a fraction is refused', () => {
    const p = buildGatewayPayoutEntry([line('sale', 1_000, 0, 9_999), line('unknown', 50, 0, 50)]);
    expect(net(p)).toEqual({ bank: 1_050, clearing: -1_000, unapplied: -50 });
    expect(() => buildGatewayPayoutEntry([line('sale', 10.5)])).toThrow('piastres');
  });

  it('balances over 2000 random payouts, with whole non-negative amounts, one side per line', () => {
    // fixed seed: a failure repeats
    let s = 629;
    const rnd = (max: number) => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return s % max;
    };
    for (let i = 0; i < 2000; i++) {
      const lines = Array.from({ length: 1 + rnd(12) }, () => {
        const kind = GATEWAY_LINE_KINDS[rnd(GATEWAY_LINE_KINDS.length)];
        const gross = rnd(200_000) - 100_000;
        return line(kind, gross, rnd(5_000) - 500, rnd(120_000));
      });
      const p = buildGatewayPayoutEntry(lines);
      const dr = p.lines.reduce((t, l) => t + l.debit, 0);
      expect(dr).toBe(p.lines.reduce((t, l) => t + l.credit, 0));
      for (const l of p.lines) {
        expect(Number.isSafeInteger(l.debit) && l.debit >= 0 && l.credit >= 0).toBe(true);
        expect(l.debit > 0 !== l.credit > 0).toBe(true);
      }
      const wantBank = Math.max(
        lines.reduce((t, l) => t + l.gross - l.fee, 0),
        0
      );
      expect(net(p).bank ?? 0).toBe(wantBank);
    }
  });
});
