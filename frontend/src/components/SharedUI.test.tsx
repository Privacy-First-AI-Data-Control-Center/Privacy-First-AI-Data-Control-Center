import { readFileSync } from 'node:fs';
import { Card, CardHeader, EmptyState, ErrorBanner, LoadingState, StatGridSkeleton, TableSkeleton } from './ui';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Modal } from './ui/Modal';

it('names the dialog, confines keyboard focus and returns it on close', () => {
  const close = vi.fn();
  function view(open: boolean) {
    return <>
      <button>Open</button>
      <Modal open={open} onClose={close} title="Edit" subtitle="Check details">
        <input aria-label="Name" />
        <button disabled>Save</button>
      </Modal>
    </>;
  }
  const { rerender } = render(view(false));
  const trigger = screen.getByText('Open');
  trigger.focus();
  rerender(view(true));
  expect(screen.getByRole('dialog', { name: 'Edit' })).toHaveAccessibleDescription('Check details');
  const first = screen.getByRole('button', { name: 'Close modal' });
  const last = screen.getByLabelText('Name');
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
  rerender(view(false));
  expect(trigger).toHaveFocus();
  expect(document.body.style.overflow).toBe('');
});
it('announces progress and empty results without reading action labels as messages', () => {
  const { rerender } = render(<StatGridSkeleton />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading statistics');
  rerender(<TableSkeleton />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading table');
  rerender(<LoadingState label="Checking" />);
  expect(screen.getByRole('status')).toHaveTextContent('Checking');
  rerender(<EmptyState title="No devices" description="Enroll one" action={<button>Start</button>} />);
  expect(screen.getByRole('status')).toHaveTextContent('No devices');
  expect(screen.getByRole('status')).not.toHaveTextContent('Start');
  const retry = vi.fn();
  rerender(<ErrorBanner message="Failed" onRetry={retry} onDismiss={() => {}} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Failed');
  expect(screen.getByRole('alert')).not.toHaveTextContent('Retry');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledOnce();
});
it('identifies card actions by heading and lets them wrap within narrow cards', () => {
  render(<Card><CardHeader title="Devices" action={<button>Enroll device</button>} /></Card>);
  const controls = screen.getByRole('group', { name: 'Devices' });
  expect(controls).toContainElement(screen.getByText('Enroll device'));
  expect(controls).toHaveClass('flex-wrap', 'max-w-full');
});

it('provides visible keyboard focus, invalid feedback and mobile field sizing', () => {
  // jsdom does not lay out media queries; check the shared stylesheet contract.
  const css = readFileSync('src/index.css', 'utf8');
  expect(css).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/);
  expect(css).toMatch(/aria-invalid=['"]true['"][^{]*\{[^}]*border-color:/);
  expect(css).toMatch(/@media \(max-width: 639px\)[\s\S]*textarea\s*\{[^}]*font-size: 16px/);
});
it('keeps Escape working if a pending action disables the focused control', () => {
  const close = vi.fn();
  render(<Modal open onClose={close} title="Review"><button disabled>Saving</button></Modal>);
  screen.getByLabelText('Close modal').blur();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});
