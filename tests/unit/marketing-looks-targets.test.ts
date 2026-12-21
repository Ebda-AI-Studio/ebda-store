import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Row 3486: the demo phones on ebda.app carry real buttons; the look files set some of them to 40 px.
const root = path.resolve(__dirname, '../../apps/marketing');
const looksDir = path.join(root, 'public/looks');
const override = readFileSync(path.join(root, 'src/app/looks-targets.css'), 'utf8');

describe('demo phone controls are 44 px', () => {
  it('every button class a look sizes under 44 px is raised by the override', () => {
    const small = new Set<string>();
    for (const f of readdirSync(looksDir).filter(n => n.endsWith('.html'))) {
      const html = readFileSync(path.join(looksDir, f), 'utf8');
      for (const m of html.matchAll(
        /#ph-[\w-]+ \.(chip|qa|add)\{[^}]*?(?:min-height|height):(?:[1-3]\d|4[0-3])px/g
      ))
        small.add(m[1]!);
    }
    expect([...small].sort()).toEqual(['add', 'chip', 'qa']);
    for (const c of small) expect(override).toMatch(new RegExp(`\\[id\\^='ph-'\\] \\.${c}\\b`));
    expect(override.match(/44px !important/g)).toHaveLength(3);
  });
  it('is loaded with the showcase', () => {
    const showcase = readFileSync(path.join(root, 'src/components/LooksShowcase.tsx'), 'utf8');
    expect(showcase).toContain("import '../app/looks-targets.css';");
  });
});
