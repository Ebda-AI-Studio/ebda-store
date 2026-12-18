'use client';

/**
 * The falling-snow layer (SNOW-EFFECT-1216). Only ever loaded by `SnowMount`, after idle, when the merchant's switch is on and
 * every gate holds: this module, the vendored foundation flake maths and `snow.css` are a separate chunk, so a store with the
 * switch off downloads none of it. The flakes come from the foundation `snowflakes()` (deterministic: the same on every render),
 * the paint is CSS transforms only, and the layer is `aria-hidden` and `pointer-events: none` (snow.css). It pauses while the
 * tab is hidden.
 */
import '@ebda/shared/snow.css';
import { SNOWFLAKE_PATH, snowflakes, type SnowDensity } from '@ebda/shared/snowfall';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';

export function SnowLayer({ density }: { density: SnowDensity }) {
  const flakes = useMemo(() => snowflakes(density), [density]);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const sync = () => setPaused(document.visibilityState === 'hidden');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  return (
    <div className="ebda-snow" aria-hidden="true" data-testid="snow-layer" data-paused={paused}>
      {flakes.map((f, i) => (
        <svg
          key={i}
          className="ebda-flake"
          viewBox="0 0 24 24"
          style={
            {
              '--x': `${f.x}%`,
              '--s': `${f.size}px`,
              '--d': `${f.duration}s`,
              '--delay': `${f.delay}s`,
              '--drift': `${f.drift}px`,
              '--o': f.opacity,
            } as CSSProperties
          }
        >
          <path d={SNOWFLAKE_PATH} />
        </svg>
      ))}
    </div>
  );
}
