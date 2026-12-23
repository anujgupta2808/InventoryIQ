import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithInventory } from '../helpers/testUtils';
import { App } from '../../src/App';
import { SecurityPage } from '../../src/pages/SecurityPage';
import { authService } from '../../src/services/authService';
import { storageService } from '../../src/services/storageService';
import { productService } from '../../src/services/productService';
import { settingsRepository } from '../../src/repositories/settingsRepository';
import { checkDatabaseHealth } from '../../src/database/db';

describe('Integration — Delete Account & Database Cleanup', () => {
  const ownerEmail = 'delete-owner@testbusiness.com';
  const ownerPass = 'DeleteTest@2026';

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    storageService.clearMemoryCache();
    await authService.logout();
  });

  it('deletes owner account, session, and local shop database records via ProfilePage Delete Account modal', async () => {
    const reg = await authService.register({
      fullName: 'Owner To Delete',
      email: ownerEmail,
      password: ownerPass,
      organizationName: 'Delete Shop'
    });
    expect(reg.success).toBe(true);
    const shopId = reg.user.organizationId;

    // Seed a product in the owner's IndexedDB shop
    await storageService.initShop(shopId);
    const prodRes = productService.addProduct({
      name: 'Temp Product',
      sku: 'DEL-001',
      price: 500,
      costPrice: 300,
      stock: 10
    });
    expect(prodRes.success).toBe(true);

    renderWithInventory(<App />);

    // Sign in as owner
    fireEvent.change(screen.getByLabelText(/^Email Address$/i), { target: { value: ownerEmail } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: ownerPass } });
    fireEvent.click(screen.getByRole('button', { name: /Sign In/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /Dashboard/i })).toBeInTheDocument();
    });

    // Open Profile page via topbar user capsule -> My Profile
    const capsule = document.querySelector('.user-capsule');
    expect(capsule).not.toBeNull();
    fireEvent.click(capsule);
    fireEvent.click(await screen.findByRole('button', { name: /My Profile/i }));

    await waitFor(() => {
      expect(screen.getByText(/Danger Zone — Delete Account/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Delete Account/i }));

    await waitFor(() => {
      expect(screen.getByText(/Delete Account Permanently/i)).toBeInTheDocument();
    });

    const confirmBtn = screen.getByRole('button', { name: /Permanently Delete Account/i });
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('Type DELETE'), { target: { value: 'DELETE' } });
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);

    // Redirects back to Login screen
    await waitFor(() => {
      expect(screen.getByText(/Sign in to your InventoryIQ workspace/i)).toBeInTheDocument();
    }, { timeout: 4000 });

    // Verify auth user, session, and local shop records are completely removed
    expect(authService.getStoredSession()).toBeNull();
    expect(authService.getStoredUsers().some(u => u.email === ownerEmail)).toBe(false);

    const healthAfter = await checkDatabaseHealth(shopId);
    expect(healthAfter.counts?.products || 0).toBe(0);

    // Old credentials can no longer sign in
    const retryLogin = await authService.login({ email: ownerEmail, password: ownerPass });
    expect(retryLogin.success).toBe(false);
    expect(retryLogin.message).toMatch(/No registered account found/i);
  });

  it('deletes staff user account without deleting the owner shop catalog and removes team membership', async () => {
    const ownerReg = await authService.register({
      fullName: 'Shop Owner',
      email: 'keeper@testbusiness.com',
      password: ownerPass,
      organizationName: 'Keeper Store'
    });
    const shopId = ownerReg.user.organizationId;

    await storageService.initShop(shopId);
    productService.addProduct({
      name: 'Keeper Item',
      sku: 'KEEP-001',
      price: 250,
      costPrice: 150,
      stock: 5
    });

    const inv = await authService.createTeamInvitation({
      name: 'Leaving Staff',
      email: 'leaving@testbusiness.com',
      role: 'staff',
      organizationId: shopId,
      organizationName: 'Keeper Store',
      invitedBy: ownerReg.user.id,
      inviterRole: 'owner'
    });

    const staffReg = await authService.register({
      fullName: 'Leaving Staff',
      email: 'leaving@testbusiness.com',
      password: ownerPass,
      organizationName: 'Keeper Store',
      inviteToken: inv.token
    });
    expect(staffReg.success).toBe(true);

    await settingsRepository.set(shopId, 'iq_team_members', [
      { id: ownerReg.user.id, name: 'Shop Owner', email: 'keeper@testbusiness.com', role: 'owner', status: 'Active' },
      { id: staffReg.user.id, name: 'Leaving Staff', email: 'leaving@testbusiness.com', role: 'staff', status: 'Active' }
    ]);

    const loginRes = await authService.login({ email: 'leaving@testbusiness.com', password: ownerPass });
    expect(loginRes.success).toBe(true);

    renderWithInventory(<SecurityPage />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Delete Account/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Delete Account/i }));
    fireEvent.change(screen.getByPlaceholderText('Type DELETE'), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: /Permanently Delete Account/i }));

    await waitFor(() => {
      expect(authService.getStoredSession()).toBeNull();
    }, { timeout: 4000 });

    // Staff account deleted, Owner account preserved
    expect(authService.getStoredUsers().some(u => u.email === 'leaving@testbusiness.com')).toBe(false);
    expect(authService.getStoredUsers().some(u => u.email === 'keeper@testbusiness.com')).toBe(true);

    // Owner shop catalog remains intact
    const health = await checkDatabaseHealth(shopId);
    expect(health.counts.products).toBe(1);

    // Team list no longer contains leaving staff member
    const teamAfter = await settingsRepository.get(shopId, 'iq_team_members');
    expect(teamAfter.some(m => m.email === 'leaving@testbusiness.com')).toBe(false);
  });
});
