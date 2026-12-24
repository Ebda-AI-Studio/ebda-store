/**
 * The pure-CSS bar charts in the admin lay one flex column per point. A long range (90 days) must still fit a phone: columns need
 * `min-w-0` and the gap has to shrink, or the chart pushes the whole page sideways. Dates sit in `ChartAxis`, under the bars.
 */
export const chartGapClass = (points: number): string => (points > 31 ? 'gap-px' : 'gap-2');

/**
 * Which points get a date under the chart: the first, the middle and the last. Three level dates fit a phone in either
 * language, long month names included; a fourth does not.
 */
export const chartTicks = (points: number): number[] => {
  const count = Math.min(points, 3);
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? 0 : Math.round((i * (points - 1)) / (count - 1))
  );
};
