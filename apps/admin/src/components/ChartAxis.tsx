import { chartTicks } from './chart-columns';

/** Date labels under a bar chart, level and inside the chart's width; follows the page direction. */
export function ChartAxis({ labels }: { labels: string[] }) {
  return (
    <div data-chart-axis className="mt-2 flex justify-between gap-2 text-xs text-muted-foreground">
      {chartTicks(labels.length).map(i => (
        <span key={i} className="whitespace-nowrap">
          {labels[i]}
        </span>
      ))}
    </div>
  );
}
