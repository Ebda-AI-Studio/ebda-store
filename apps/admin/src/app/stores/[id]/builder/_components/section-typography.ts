import type { SectionTypographyOverride, ZoneOverride } from '@ebda/shared';
import type { SectionTypographyRole } from '../../../../../components/section-design/SectionTypographyBlock';

/** The next `typography` value after editing one role; undefined when no role is left. */
export function nextTypography(
  current: SectionTypographyOverride | undefined,
  role: SectionTypographyRole,
  patch: Partial<ZoneOverride> | null
): SectionTypographyOverride | undefined {
  const rest = { ...(current ?? {}) } as SectionTypographyOverride;
  if (patch === null) delete rest[role as keyof SectionTypographyOverride];
  else
    (rest as Record<string, ZoneOverride>)[role] = {
      ...((current as Record<string, ZoneOverride> | undefined)?.[role] ?? {}),
      ...patch,
    };
  return Object.keys(rest).length ? rest : undefined;
}
