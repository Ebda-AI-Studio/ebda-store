/**
 * The pure-CSS bar charts lay one flex column per point. A long range (90 days) must still fit a phone: columns need `min-w-0`,
 * the gap has to shrink, and only some columns are labelled, or the chart pushes the whole page sideways (register: answer-engine).
 */
export const chartGapClass = (points: number): string => (points > 31 ? 'gap-px' : 'gap-2');

/** Label every Nth column, at most seven labels. */
export const chartLabelStep = (points: number): number => Math.max(1, Math.ceil(points / 7));
