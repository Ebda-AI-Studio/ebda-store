/**
 * Screen-guide read tools (plan 4 SL-SCOPE-1 coverage ratchet). Capabilities that are help or information only (`free` in the registry; a tool may never be weaker than its capability, so the
 * confirm/preview ones are DEEP_LINK_ONLY instead): the assistant answers "where and how" with the screen path and the help guide, and never does the action
 * itself. All `free` and read-only, and they read ONLY the in-memory capability registry (no database, no merchant data), so there is no store scope to
 * leak. Each tool is one capability, so the coverage guard sees it as covered. Do not add a write here: a task the assistant can DO belongs in a change tool.
 */
import { z } from 'zod/v3';
import type { RegistryView, ToolSpec } from '@ebda/shared/smart-layer';

/** capability id -> tool name. The ids are the ones the coverage baseline used to list. */
const GUIDES: Record<string, string> = {
  'chat.ref-help': 'guide_chat_help',
  'integrations.shopper-mcp': 'guide_shopper_mcp',
  'storefront.contact-enquiry': 'guide_contact_enquiries',
  'wallet.help-dup': 'guide_wallet_credit',
};

const empty = z.object({}).strict();

export function guideTools(registry: RegistryView): ToolSpec[] {
  return Object.entries(GUIDES).map(
    ([capabilityId, name]) =>
      ({
        name,
        capabilityId,
        policy: 'free',
        undo: 'none',
        resultTrust: 'typed-source',
        description: `Where and how to do this in the app: "${registry.caps.get(capabilityId)?.title.en ?? capabilityId}". Returns the screen and the help guide to cite; the assistant does not perform this task itself, the merchant does it on that screen.`,
        args: empty,
        jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
        read: async (ctx: { locale: 'ar' | 'en' }) => {
          const c = registry.caps.get(capabilityId);
          return {
            capabilityId,
            title: c?.title[ctx.locale] ?? capabilityId,
            screen: c?.appPaths[0] ?? null,
            helpArticle: c?.helpArticle ?? null,
            doneOnScreen: true,
          };
        },
      }) as unknown as ToolSpec
  );
}
