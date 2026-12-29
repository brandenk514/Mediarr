import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ColumnChart, GrowthChart, StatsPanel } from './stats-charts';

describe('GrowthChart', () => {
  const day = (date: string, titles: number) => ({ day: date, label: date, titles });

  it('draws one recorded day as a level line, not as a fall to zero', () => {
    const { container } = render(
      <GrowthChart points={[day('2026-12-05', 34)]} startLabel="December 5" endLabel="Today" />,
    );
    expect(container.querySelector('polyline')).toHaveAttribute('points', '0,0 100,0');
    expect(container.querySelector('polygon')).toHaveAttribute('points', '0,0 100,0 100,100 0,100');
    // One day has one label, not a start and an end.
    expect(screen.getByText('Today')).toBeVisible();
    expect(screen.queryByText('December 5')).toBeNull();
  });

  it('draws a line through several recorded days', () => {
    const { container } = render(
      <GrowthChart
        points={[day('2026-12-01', 5), day('2026-12-02', 5), day('2026-12-05', 10)]}
        startLabel="December 1"
        endLabel="Today"
      />,
    );
    expect(container.querySelector('polyline')).toHaveAttribute('points', '0,50 25,50 100,0');
    expect(screen.getByText('December 1')).toBeVisible();
  });
});

describe('ColumnChart', () => {
  it('scrolls many columns instead of squeezing or cutting their labels', () => {
    render(
      <StatsPanel title="Release decade">
        <ColumnChart
          bars={[
            { label: '1980s', value: 4, display: '4' },
            { label: '1990s', value: 5, display: '5' },
          ]}
        />
      </StatsPanel>,
    );
    const label = screen.getByText('1980s');
    expect(label).not.toHaveClass('truncate');
    expect(label.closest('li')).toHaveClass('min-w-9');
    expect(label.closest('ul')?.parentElement).toHaveClass('overflow-x-auto');
    // Without it the panel grows with the chart, and nothing scrolls.
    expect(label.closest('section')).toHaveClass('min-w-0');
  });

  it('marks an unknown figure with a dash and leaves a 0 bare', () => {
    render(
      <ColumnChart
        bars={[
          { label: '1', value: null, display: '' },
          { label: '2', value: 0, display: '0' },
        ]}
      />,
    );
    expect(screen.getByText('—')).toBeVisible();
    expect(screen.getByText('1: not recorded')).toBeInTheDocument();
    expect(screen.queryByText('0')).toBeNull();
  });
});
