import React from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithInventory } from '../helpers/testUtils';
import { App } from '../../src/App';
import { authService } from '../../src/services/authService';
import { permissionService } from '../../src/services/permissionService';

describe('Integration — Team Invitation & Invited Member Login Flow', () => {
  const ownerEmail = 'owner@invitetest.com';
  const ownerPass = 'OwnerPass@2026';
  const staffEmail = 'cashier@invitetest.com';
  const staffPass = 'CashierPass@2026';

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    await authService.logout();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('allows invited member to accept invitation link, set password, join owner organization, and log in with assigned role', async () => {
    // 1. Register Owner
    const ownerReg = await authService.register({
      fullName: 'Anuj Owner',
      email: ownerEmail,
      password: ownerPass,
      organizationName: 'Apex Electronics'
    });
    expect(ownerReg.success).toBe(true);
    const ownerOrgId = ownerReg.user.organizationId;

    // 2. Owner creates invitation for a staff member
    const inviteRes = await authService.createTeamInvitation({
      name: 'Rohan Staff',
      email: staffEmail,
      role: 'staff',
      organizationId: ownerOrgId,
      organizationName: 'Apex Electronics',
      invitedBy: ownerReg.user.id,
      inviterRole: 'owner'
    });

    expect(inviteRes.success).toBe(true);
    expect(inviteRes.token).toBeTruthy();
    expect(inviteRes.inviteUrl).toContain(`invite=${inviteRes.token}`);
    expect(inviteRes.inviteUrl).toContain('#/register');

    // 3. Invited member opens the invite URL in browser
    const parsedUrl = new URL(inviteRes.inviteUrl);
    window.history.replaceState({}, '', `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`);

    renderWithInventory(<App />);

    // App routes directly to Accept Team Invitation screen with pre-filled details
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Accept Team Invitation/i })).toBeInTheDocument();
      expect(screen.getByText(/Organization Invitation \(STAFF\)/i)).toBeInTheDocument();
    });

    const emailField = screen.getByLabelText(/Email Address/i);
    const orgField = screen.getByLabelText(/Organization Name/i);
    expect(emailField.value).toBe(staffEmail);
    expect(emailField).toBeDisabled();
    expect(orgField.value).toBe('Apex Electronics');
    expect(orgField).toBeDisabled();

    // 4. Invited member chooses their own password and activates account
    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Rohan Staff' } });
    fireEvent.change(screen.getByLabelText(/^Password \*/i), { target: { value: staffPass } });
    fireEvent.change(screen.getByLabelText(/Confirm Password \*/i), { target: { value: staffPass } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Accept Invitation & Create Account/i }));

    // Redirects to Login screen with invited email prefilled
    await waitFor(() => {
      expect(screen.getByText(/Sign in to your InventoryIQ workspace/i)).toBeInTheDocument();
    }, { timeout: 4000 });

    // 5. Invited member signs in with their email & new password
    fireEvent.change(screen.getByLabelText(/^Email Address$/i), { target: { value: staffEmail } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: staffPass } });
    fireEvent.click(screen.getByRole('button', { name: /Sign In/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /Dashboard/i })).toBeInTheDocument();
    });

    // 6. Verify session belongs to Owner's organizationId with exact 'staff' RBAC role
    const activeSession = authService.getStoredSession();
    expect(activeSession).not.toBeNull();
    expect(activeSession.user.email).toBe(staffEmail);
    expect(activeSession.user.organizationId).toBe(ownerOrgId);
    expect(activeSession.user.role).toBe('staff');
    expect(permissionService.hasPermission(activeSession.user.role, 'sales.create')).toBe(true);
    expect(permissionService.hasPermission(activeSession.user.role, 'database.reset')).toBe(false);
    expect(permissionService.hasPermission(activeSession.user.role, 'members.invite')).toBe(false);
  });

  it('prevents role escalation (admin inviting admin) and rejects registering wrong email with invite token', async () => {
    const ownerReg = await authService.register({
      fullName: 'Owner Two',
      email: 'owner2@invitetest.com',
      password: ownerPass,
      organizationName: 'Beta Retail'
    });

    const escalationAttempt = await authService.createTeamInvitation({
      name: 'Rogue Admin',
      email: 'rogue@invitetest.com',
      role: 'admin',
      organizationId: ownerReg.user.organizationId,
      organizationName: 'Beta Retail',
      invitedBy: 'admin-1',
      inviterRole: 'admin'
    });
    expect(escalationAttempt.success).toBe(false);
    expect(escalationAttempt.message).toMatch(/Administrators cannot invite other Administrators/i);

    const validInvite = await authService.createTeamInvitation({
      name: 'Target Manager',
      email: 'manager@invitetest.com',
      role: 'manager',
      organizationId: ownerReg.user.organizationId,
      organizationName: 'Beta Retail',
      invitedBy: ownerReg.user.id,
      inviterRole: 'owner'
    });
    expect(validInvite.success).toBe(true);

    const hijackAttempt = await authService.register({
      fullName: 'Wrong Email User',
      email: 'attacker@invitetest.com',
      password: staffPass,
      organizationName: 'Beta Retail',
      inviteToken: validInvite.token
    });
    expect(hijackAttempt.success).toBe(false);
    expect(hijackAttempt.message).toMatch(/invitation was issued for manager@invitetest\.com/i);
  });
});
