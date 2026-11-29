import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ReadOnlyNotice, RoleGate } from './RoleGate';

describe('RoleGate and ReadOnlyNotice', () => {
  it('renders protected children when role has permission', () => {
    render(
      <RoleGate role="ADMIN" permission="policies:manage">
        <button type="button">Create Policy</button>
      </RoleGate>,
    );

    expect(screen.getByRole('button', { name: 'Create Policy' })).toBeInTheDocument();
  });

  it('hides children by default when role lacks permission', () => {
    render(
      <RoleGate role="VIEWER" permission="policies:manage">
        <button type="button">Create Policy</button>
      </RoleGate>,
    );

    expect(screen.queryByRole('button', { name: 'Create Policy' })).not.toBeInTheDocument();
  });

  it('disables children with a clear read-only tooltip when mode="disable" for VIEWER', () => {
    render(
      <RoleGate role="VIEWER" permission="alerts:triage" mode="disable">
        <button type="button">Acknowledge Alert</button>
      </RoleGate>,
    );

    const wrapper = screen.getByTitle(/Read-only VIEWER role/i);
    expect(wrapper).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Acknowledge Alert' })).toBeInTheDocument();
  });

  it('renders ReadOnlyNotice only for VIEWER or missing role', () => {
    const { rerender } = render(<ReadOnlyNotice role="VIEWER" />);
    expect(screen.getByRole('note')).toHaveTextContent(/read-only VIEWER/i);

    rerender(<ReadOnlyNotice role="MEMBER" />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
