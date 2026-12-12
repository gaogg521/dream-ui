/**
 * @license
 * Copyright 2026 One Work
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAutoFinishCountdown } from '@/renderer/pages/enterprise/hooks/useAutoFinishCountdown';

const Probe: React.FC<{ active: boolean; onFinish: () => void }> = ({ active, onFinish }) => {
  const remaining = useAutoFinishCountdown(active, 3, onFinish);
  return <span data-testid='remaining'>{remaining}</span>;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (seconds: number) => {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000);
  });
};

describe('useAutoFinishCountdown', () => {
  it('counts down and finishes once', () => {
    const onFinish = vi.fn();
    render(<Probe active onFinish={onFinish} />);

    expect(screen.getByTestId('remaining')).toHaveTextContent('3');
    tick(1);
    expect(screen.getByTestId('remaining')).toHaveTextContent('2');
    expect(onFinish).not.toHaveBeenCalled();

    tick(2);
    expect(onFinish).toHaveBeenCalledTimes(1);

    // The timer keeps ticking until the caller navigates away; it must not
    // fire again on every following second.
    tick(5);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('does nothing while inactive', () => {
    const onFinish = vi.fn();
    render(<Probe active={false} onFinish={onFinish} />);

    tick(10);

    expect(onFinish).not.toHaveBeenCalled();
    expect(screen.getByTestId('remaining')).toHaveTextContent('3');
  });

  it('restarts from the top when the step is entered again', () => {
    const onFinish = vi.fn();
    const { rerender } = render(<Probe active onFinish={onFinish} />);

    tick(2);
    expect(screen.getByTestId('remaining')).toHaveTextContent('1');

    rerender(<Probe active={false} onFinish={onFinish} />);
    expect(screen.getByTestId('remaining')).toHaveTextContent('3');

    rerender(<Probe active onFinish={onFinish} />);
    tick(1);
    expect(screen.getByTestId('remaining')).toHaveTextContent('2');
    expect(onFinish).not.toHaveBeenCalled();
  });
});
