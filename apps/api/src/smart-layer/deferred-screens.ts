/**
 * The assistant's read tools, without screens that are built but not open yet (register row 3515 (c)): `show_me_where` does not name one while
 * the store does not have its feature. The tax e-receipt connection waits on papers (PAPERS-DEFER-1); the day a store gets `eta_ereceipt` it is
 * named again. This is not plan gating: a paid feature the store could upgrade to is still named.
 */
import type { ToolSpec, TurnCtx } from '@ebda/shared/smart-layer';
import { featureService } from '../services/feature.service';
import { readTools, type ToolDeps } from './tools/read.tools';

const DEFERRED = [['order.eta-receipts', 'eta_ereceipt']] as const;
const SCREEN_TOOL = 'show_me_where';

export function openReadTools(deps: ToolDeps): ToolSpec[] {
  return readTools(deps).map(tool => {
    if (tool.name !== SCREEN_TOOL) return tool;
    return {
      ...tool,
      read: async (ctx: TurnCtx, args: unknown) => {
        const caps = new Map(deps.registry.caps);
        for (const [capability, feature] of DEFERRED) {
          // a flag that cannot be read keeps the screen hidden
          if (!(await featureService.isFeatureEnabled(ctx.storeId, feature).catch(() => false)))
            caps.delete(capability);
        }
        // left out BEFORE the tool ranks and cuts its list, so a hidden screen does not cost the merchant one of the answers
        const open = readTools({ ...deps, registry: { ...deps.registry, caps } });
        return open.find(t => t.name === SCREEN_TOOL)!.read!(ctx, args as never);
      },
    };
  });
}
