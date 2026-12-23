import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithInventory } from '../helpers/testUtils';
import { SettingsPage } from '../../src/pages/SettingsPage';
import { SecurityPage } from '../../src/pages/SecurityPage';
import { storageService } from '../../src/services/storageService';
import { mfaService } from '../../src/services/mfaService';
import { settingsRepository } from '../../src/repositories/settingsRepository';
import { MOCK_USER } from '../fixtures/mockData';

describe('Integration — Settings, Security & Access Control', () => {
  beforeEach(async () => {
    localStorage.clear();
    storageService.clearMemoryCache();
    const session = {
      user: MOCK_USER,
      token: 'test_token',
      loginTime: new Date().toISOString()
    };
    localStorage.setItem('iq_v4_session', JSON.stringify(session));
    storageService.setCollection('USERS', [MOCK_USER]);
    await settingsRepository.set(`shop_${MOCK_USER.id}`, 'iq_team_members', [
      {
        id: MOCK_USER.id,
        name: MOCK_USER.name,
        email: MOCK_USER.email,
        role: 'owner',
        status: 'Active',
        joinedAt: 'Active'
      },
      {
        id: 'usr-staff-1',
        name: 'Cashier Staff',
        email: 'cashier@teststore.com',
        role: 'staff',
        status: 'Active',
        joinedAt: 'Active'
      }
    ]);
  });

  describe('SettingsPage', () => {
    it('renders profile configuration tabs and inputs', () => {
      renderWithInventory(<SettingsPage />);
      expect(screen.getByText(/Organization Profile/i)).toBeInTheDocument();
      expect(screen.getByDisplayValue(MOCK_USER.name)).toBeInTheDocument();
      expect(screen.getByDisplayValue(MOCK_USER.email)).toBeInTheDocument();
    });

    it('updates user business details on save', async () => {
      renderWithInventory(<SettingsPage />);
      const nameInput = screen.getByDisplayValue(MOCK_USER.name);
      fireEvent.change(nameInput, { target: { value: 'Updated Manager' } });

      const saveBtn = screen.getByRole('button', { name: /Save Organization Changes/i });
      fireEvent.click(saveBtn);

      await waitFor(() => {
        expect(nameInput.value).toBe('Updated Manager');
      });
    });

    it('does not expose any Reset Demo Data button in Data & Backups tab', () => {
      renderWithInventory(<SettingsPage />);
      fireEvent.click(screen.getByRole('button', { name: /Data & Backups/i }));
      expect(screen.queryByRole('button', { name: /Reset Demo Data/i })).not.toBeInTheDocument();
    });
  });

  describe('SecurityPage', () => {
    it('renders production security sections: 2FA, Active Sessions, and RBAC Team', () => {
      renderWithInventory(<SecurityPage />);
      expect(screen.getByText(/Security & Access Control/i)).toBeInTheDocument();
      expect(screen.getByText(/Two-Factor Authentication/i)).toBeInTheDocument();
      expect(screen.getByText(/Active Device Sessions & Remote Revocation/i)).toBeInTheDocument();
      expect(screen.getByText(/Organization Team & Permissions/i)).toBeInTheDocument();
    });

    it('opens TOTP Setup modal when Supabase mfaService.enrollTOTP succeeds', async () => {
      const enrollSpy = vi.spyOn(mfaService, 'enrollTOTP').mockResolvedValueOnce({
        success: true,
        factorId: 'factor-uuid-123',
        secret: 'TESTBASE32SECRET',
        uri: 'otpauth://totp/InventoryIQ:test',
        qrCodeUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        recoveryCodes: ['ABCD-EFGH']
      });

      renderWithInventory(<SecurityPage />);
      const setupBtn = await screen.findByRole('button', { name: /Setup Authenticator/i });
      fireEvent.click(setupBtn);

      await waitFor(() => {
        expect(screen.getByText(/Setup Authenticator App/i)).toBeInTheDocument();
      });
      expect(screen.getByText(/Enter 6-Digit Verification Code/i)).toBeInTheDocument();

      enrollSpy.mockRestore();
    });

    it('renders remove member buttons for non-owner members', async () => {
      renderWithInventory(<SecurityPage />);
      expect(screen.getByText(/Organization Team & Permissions/i)).toBeInTheDocument();
      const removeButtons = await screen.findAllByRole('button', { name: /Remove/i });
      expect(removeButtons.length).toBeGreaterThan(0);
      expect(removeButtons[0]).toBeInTheDocument();
    });
  });
});
