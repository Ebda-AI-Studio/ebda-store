import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The Ebda Chat help guides on help.ebda.app/whatsapp/ equal their source (ebda-whatsapp docs/help/{ar,en}/NN-slug.md,
 * vendored verbatim in apps/help/wa-source/ by `node apps/help/scripts/import-wa-help.mjs <docs/help>`). PINNED_SHA256 pins
 * each vendored file to the version the WhatsApp session published: when they ship new text, re-import and update the
 * hashes together. The word comparison fails if a published page differs from its source (link targets aside).
 */
const HELP = path.resolve(__dirname, '../../apps/help');
const PINNED_SHA256: Record<string, string> = {
  'ar/01-verify-your-business-on-meta.md':
    '0db56ec432a749d9b4207abbe32d31b49a9f9eea8b158f87d2de00bb3658d5db',
  'ar/02-connect-your-own-number.md':
    '3703f4a57c059387734011ef678ee1fdb7c47dfa3aca2eeab0e358f9b68a50e2',
  'ar/03-use-the-shared-number.md':
    '153688528193a23deb4d6dd050d1c673097c5e0430f33d8795655d342745fa8a',
  'ar/04-templates-and-the-24-hour-window.md':
    'f3586a832276dcbb7885468a057691bacf00f9030dc621df213bb5ad22104757',
  'ar/05-cod-confirmations.md': '7cc80e8e0dfe9991cd93e43b50b902742e69950090f110976e8d08a80b8a608f',
  'ar/06-instapay-orders-in-whatsapp.md':
    '222f57a964e2902d926a5c3125f17eae375d2a833bd58c0ca72af7c3895dd569',
  'ar/07-ai-agent.md': 'b15c530e94893b42ae798b24724662fc2b8dbdd35764b7d3fc0b8da1f8040bda',
  'ar/08-campaigns-and-opt-out.md':
    '7f9e117c3649335cf68d23258d474c82982345071b2dc7118b60e850623a545b',
  'ar/09-wallet-top-ups-and-refunds.md':
    '568a663b7af842f3861e14bc755bae43b3a011dabe94cf16e8d53fe128e92b82',
  'ar/10-meta-fees-explained.md':
    '721e543bcf8840a0df717649c021660341c39fc866d99ea3f934ecd3227d7b86',
  'ar/11-service-menu-hours-and-location.md':
    '778b6d30d6cdc26f9649aa5f3c45038c239070910e66b3c9b45ca50ee283c4c6',
  'ar/12-delete-your-workspace.md':
    'b0e28ada7310f7fc092add38d16068cfecd3b1213ff17a97a4e52d11d245e732',
  'ar/13-your-customers-data.md':
    '76d0b4fe85a964ea7c8d614108ac143717078ed5dd9a6e90385141bad7866c99',
  'ar/14-team-members-and-seats.md':
    '7fc46a61d18597d7b00bc930ce87da7a8dc8180eeebcde3435370c48960650c4',
  'ar/15-your-products-on-whatsapp.md':
    '6d92b917e75421bf02ddbc3a966eed284e1a1ce7faca2294776e3301a34abf9e',
  'ar/16-write-and-submit-a-template.md':
    'ea9fd6c2b06ea5a87fd8746e5d1fb743e01bdecb8a01d67365dd22d17ae5caf9',
  'ar/17-template-review-and-rejections.md':
    'abfb457306a26afec97a85f187584f725ec035dde154a4d6cc8e5c2ddde8113e',
  'ar/18-sign-in-language-and-sign-out.md':
    'a98ef2ff0929239d05730f6efc055c8ac95fcb099940d4dad876e8afe57758ec',
  'ar/19-find-your-conversations.md':
    'b4bc7e98759149f99d9e92b2e8961f29310e7c8c5cd603c9123062ada868e4fa',
  'ar/20-read-a-conversation-and-live-updates.md':
    'c7f6de0c006f50dd8d4fc914cb2a44e90bea045652f84ae0fe1558817645cbbf',
  'ar/21-send-files-in-chat.md': 'ce666420a770ac7ecb1d67bcce5c4819cb227f7678f0ca94aab47f3c7d3efe91',
  'ar/22-failed-messages-and-sending-limits.md':
    '52cce12b3d087fd4c8ffa4690158f7cd281a629b33d854f41d3f0150f97c981d',
  'ar/23-notes-tags-and-quick-replies.md':
    '507f6a6d436bb864225d7570776ad0d44d9f9a404589a20550d214f97f4f3f1d',
  'ar/24-weekly-summary.md': 'a18535d4a6d03de315ee7f351c08e38f5713ce5e35bfced446801914f8217a1f',
  'ar/25-alerts-and-notices.md': '39f0faae428d091aeecefc1bf8554afd1d8d98eb432ecf417d8b1002328a440a',
  'ar/26-verification-codes-on-whatsapp.md':
    '5438bf97978bfab6154df8d83b1d9e74069e2ce02c8d086b19b5628ab20ae89b',
  'ar/27-connect-your-systems.md':
    '53571ccf8986f7f6f4f871fa030a2a643caa43eb8eeab71a7ccf329be6b783ac',
  'ar/28-terms-privacy-and-meta-data-deletion.md':
    '41ea4975c56d0aeab01a4a596116a3e1436a96662ccc841c5ff82666cb2bd561',
  'ar/29-all-ebda-chat-guides.md':
    'e0bd6883db0b536622a880361e50b7c5fec641800bd5aad10b88230973a95f75',
  'en/01-verify-your-business-on-meta.md':
    'fee1d100d32e6a34012f8f6e1af1d36d2ec153cce8fbf40f651568b8e3c52509',
  'en/02-connect-your-own-number.md':
    '2172df5594d96e78e9c6d8a7e74976a3136cbb75dbce846c8da796025af0d8d9',
  'en/03-use-the-shared-number.md':
    '70cc33f5b911a62875b85ad290e7042eda595a6e8e5a6901c16dc9560c032876',
  'en/04-templates-and-the-24-hour-window.md':
    '492d692fd01c6b57d6be6f721202cc7ec9ff8c032f7a52718ceb81ef98d5dd75',
  'en/05-cod-confirmations.md': 'a7ac394a6c041d8b792900270923b4a59961d4c22cedd2649f06e6548b5f885f',
  'en/06-instapay-orders-in-whatsapp.md':
    'f25b38c8332fb78cd06dbbfdb00ae15d33f42ab393ba04c0dcbb7ef0fcbb6a95',
  'en/07-ai-agent.md': '0ed78059fec03e332af470457ede614b3515bd7e3e12600a7f599cc1888025b8',
  'en/08-campaigns-and-opt-out.md':
    '3c45c20d19d09d5ff4287ef22800ca5d07222ebb842e1ede5d494619f7767bcd',
  'en/09-wallet-top-ups-and-refunds.md':
    'bf5ef6232e52d6e1f129638619a8f596acf5d236a504f2cf2681af8a30577064',
  'en/10-meta-fees-explained.md':
    '70800e78c6eaefacf07b0a21472bf7f954f77733a93a86ea880c4467c6ea0437',
  'en/11-service-menu-hours-and-location.md':
    '09e04151908ae0007864719098a24e9eb198a846dd02df62f28d022637aea408',
  'en/12-delete-your-workspace.md':
    '7ac321e999f1e1418ba379ddc36a20e86c75049f612910732da93873cf4bf36c',
  'en/13-your-customers-data.md':
    'e3643cd1b68e12fe889ae0cc24761d697b87bbe8e001e1e20fcdbf8dafeb5b8a',
  'en/14-team-members-and-seats.md':
    '999c1f930471900ad9b3d8f3b1c3547cf8e62f18f474007ff0edfe950498a312',
  'en/15-your-products-on-whatsapp.md':
    '579528cf2381ccd6b377725a0ca168de9269defb54d4a2a97e5e96317780f691',
  'en/16-write-and-submit-a-template.md':
    '7c40acd2c1c383d7b70126501abdf04159982a9c77a1e9de9ee227386800b3ff',
  'en/17-template-review-and-rejections.md':
    'eb65d4bf24b09c7ab1384f8a77cf8a107da28e743c2f5fa0e77d23e7d8373adb',
  'en/18-sign-in-language-and-sign-out.md':
    '922b69dd1558ba6682d56b75dcc94fb5165464f1dd659e8972cdada8e31e1bd0',
  'en/19-find-your-conversations.md':
    '419bfb5fbfcbc78dbc89f66a0161114d2f1173d9454fec69fa9ebc2b1922630a',
  'en/20-read-a-conversation-and-live-updates.md':
    'e5b8a1a967a9f36a7668c77c207f970a99d10837e65f0db5d1efbfbf9bf74c9d',
  'en/21-send-files-in-chat.md': 'dad69dd329738d1613f6b06e99a84e2bd449b9b0cc508aa59768811f8bc1da88',
  'en/22-failed-messages-and-sending-limits.md':
    '0a5928c1ec089866b086a79ff8d409b845bc610884c93d6a73fe8ef3cf8a3e40',
  'en/23-notes-tags-and-quick-replies.md':
    '00a966def5d27f3c6b61884df0bb1931301121c16a55b2790e986893661724a6',
  'en/24-weekly-summary.md': '3aa049404700da2e6c6488f8dbac99be6c331f99b8558fefb9414b6cefb69c71',
  'en/25-alerts-and-notices.md': 'ab80d29d5395dd92b42827897eb5047447baebf664a126840d9c89bb29d289d6',
  'en/26-verification-codes-on-whatsapp.md':
    '212a13ddc9a919cb935a2bf608745a45bc4c360372161715c771e04701a216b9',
  'en/27-connect-your-systems.md':
    '8adae6b6959fa9ddf3627537ad668e216abdd3cc38b5d2b2e5775c354df08de7',
  'en/28-terms-privacy-and-meta-data-deletion.md':
    '4308de0bed6e58470cce48be6a3044a544f9944e61c47d45be0ae823bcc721c8',
  'en/29-all-ebda-chat-guides.md':
    '014995eb870bbcc94704706bda308ff388511ee4d3451981fb8d2d1ae8c18db5',
};
const tokens = (t: string) => t.match(/[\p{L}\p{N}]+/gu) ?? [];
const noTargets = (t: string) => t.replace(/\]\([^)]*\)/g, ']');

describe('Ebda Chat help guides equal their vendored source', () => {
  it('every vendored file is exactly the pinned version, and none is unpinned', () => {
    const found: string[] = [];
    for (const lang of ['ar', 'en'])
      for (const f of readdirSync(path.join(HELP, 'wa-source', lang))) found.push(`${lang}/${f}`);
    expect(found.sort()).toEqual(Object.keys(PINNED_SHA256).sort());
    for (const [name, sha] of Object.entries(PINNED_SHA256))
      expect(
        createHash('sha256')
          .update(readFileSync(path.join(HELP, 'wa-source', name)))
          .digest('hex'),
        name
      ).toBe(sha);
  });

  for (const lang of ['ar', 'en'])
    for (const name of Object.keys(PINNED_SHA256).filter(n => n.startsWith(lang + '/'))) {
      it(`${name}: the published page has the source's words`, () => {
        const slug = name.slice(lang.length + 4).replace(/\.md$/, '');
        const src = readFileSync(path.join(HELP, 'wa-source', name), 'utf8');
        const mdx = readFileSync(
          path.join(HELP, 'content', lang, 'whatsapp', `${slug}.mdx`),
          'utf8'
        );
        const body = mdx.replace(/^---\n[\s\S]*?\n---\n/, '');
        const title =
          /^title:\s*'(.*)'\s*$/m.exec(mdx)?.[1] ?? /^title:\s*"(.*)"\s*$/m.exec(mdx)?.[1] ?? '';
        const clean = (s: string) => s.replace(/\*\*/g, '').replace(/`/g, '');
        const source = src.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^\s*# .*\n/, '');
        expect(tokens(noTargets(clean(body)))).toEqual(tokens(noTargets(clean(source))));
        expect(tokens(clean(src.match(/^# (.*)$/m)![1]))).toEqual(
          tokens(title.replace(/''/g, "'"))
        );
      });
    }

  it('negative control: a dropped word is detected', () => {
    const src = readFileSync(
      path.join(HELP, 'wa-source', 'en', '08-campaigns-and-opt-out.md'),
      'utf8'
    );
    expect(tokens(src.replace('opt-out', ''))).not.toEqual(tokens(src));
  });

  it('the service menu guide (11) is published in both locales', () => {
    for (const lang of ['ar', 'en'])
      expect(readdirSync(path.join(HELP, 'content', lang, 'whatsapp'))).toContain(
        'service-menu-hours-and-location.mdx'
      );
  });

  it('every vendored guide is published in both locales (none left behind)', () => {
    for (const lang of ['ar', 'en']) {
      const slugs = readdirSync(path.join(HELP, 'wa-source', lang)).map(f =>
        f.slice(3).replace(/\.md$/, '')
      );
      expect(slugs.length).toBeGreaterThan(0);
      expect(
        readdirSync(path.join(HELP, 'content', lang, 'whatsapp'))
          .map(f => f.replace(/\.mdx$/, ''))
          .sort()
      ).toEqual(slugs.sort());
    }
  });
});
