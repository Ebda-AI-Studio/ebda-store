/**
 * A settings form that could not be read must not offer to save: it would write its defaults over the shop's real
 * settings. A screen that writes settings handles the failed read (the error box, or a "load failed" state), or is
 * listed below with the reason it cannot write unread values.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../../apps/admin/src');

// A PUT or PATCH of the shop itself, or of an address that holds settings.
const SAVES_SETTINGS =
  /api(?:Put|Patch)(?:<[^()]*?>)?\(\s*(?:`[^`]*(?:stores\/\$\{storeId\}|\/settings|\/config|\/seo|\/social|\/theme|\/announcement|\/floating-widget|\/branding-bundle|\/marketing-pixels|\/platform-vat)`|'[^']*platform-vat'|ENDPOINT|endpoint\b|base\b)/;
const HANDLES_FAILED_READ = /<ErrorState|setLoadError|setLoadFailed|setFailed\(/;

const CANNOT_WRITE_UNREAD: Record<string, string> = {
  'app/stores/[id]/_hooks/useDashboardData.ts': 'its page draws no form without the shop',
  'app/stores/[id]/abandoned-carts/_hooks/useAbandonedCarts.ts': 'its page shows the error box',
  'app/stores/[id]/gold-rates/_components/GoldSettingsCard.tsx': 'its page draws it only when read',
  'app/stores/[id]/marketing-pixels/_hooks/useMarketingPixels.ts':
    'its page draws no form without the shop',
  'app/stores/[id]/payment-settings/_components/GatewayConnectCard.tsx':
    'its page draws it only when read',
  'app/stores/[id]/products/[productId]/recommendations/_components/AutoRecommendationsSwitch.tsx':
    'writes one switch the merchant just pressed',
  'app/stores/[id]/tax/_components/TaxTimeZoneCard.tsx': 'draws nothing without the shop',
  'components/NavMenuEditor.tsx': 'no screen draws it',
  'components/orders/PackingSlipNoteField.tsx': 'its page draws it only when read',
  'components/OwnerMailsPanel.tsx': 'an unread switch is replaced by a retry',
  'components/ReceiptBarcodePicker.tsx': 'its only screen draws it when the shop was read',
};

const screens = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f))
  .map(file => ({ file, text: readFileSync(join(SRC, file), 'utf8') }))
  .filter(s => SAVES_SETTINGS.test(s.text));

describe('a settings screen after a failed read', () => {
  it('reads screens that exist', () => {
    expect(screens.length).toBeGreaterThan(20);
  });

  it('every screen that saves settings handles a failed read', () => {
    const bare = screens
      .filter(s => !HANDLES_FAILED_READ.test(s.text) && !(s.file in CANNOT_WRITE_UNREAD))
      .map(s => s.file);
    expect(bare).toEqual([]);
  });

  it('a listed screen that handles the failed read itself is taken off the list', () => {
    const bare = screens.filter(s => !HANDLES_FAILED_READ.test(s.text)).map(s => s.file);
    expect(Object.keys(CANNOT_WRITE_UNREAD).filter(f => !bare.includes(f))).toEqual([]);
  });
});
