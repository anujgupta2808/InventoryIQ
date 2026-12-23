/**
 * Production Authentication & Identity Service
 * Integrates Supabase Auth with PostgreSQL Row-Level Security, TOTP MFA,
 * and remote session lifecycle management.
 * NEVER stores plaintext passwords or seeds default/demo accounts.
 */

import { supabase, isSupabaseConfigured } from './supabaseClient.js';
import { mfaService } from './mfaService.js';
import { sessionService } from './sessionService.js';
import {
  derivePasswordHash,
  verifyPassword,
  generateSessionToken,
  isSessionExpired
} from '../utils/cryptoAuth.js';
import { safeGet, safeSet } from '../utils/storageUtils.js';
import { STORAGE_KEYS, storageService } from './storageService.js';
import { isValidEmail, isValidGSTIN } from '../utils/validators.js';

export function validatePasswordPolicy(password) {
  const str = String(password || '');
  if (str.length < 8) {
    return { valid: false, message: 'Password must be at least 8 characters long.' };
  }
  if (!/[A-Z]/.test(str)) {
    return { valid: false, message: 'Password must include at least one uppercase letter (A-Z).' };
  }
  if (!/[a-z]/.test(str)) {
    return { valid: false, message: 'Password must include at least one lowercase letter (a-z).' };
  }
  if (!/[0-9]/.test(str) && !/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(str)) {
    return { valid: false, message: 'Password must include at least one number or special character.' };
  }
  return { valid: true };
}

export class AuthService {
  constructor() {
    this.sessionStorageKey = 'iq_v4_session';
    this.legacySessionKey = 'iq_v3_session';
  }

  getStoredUsers() {
    try {
      const users = safeGet(STORAGE_KEYS.USERS, null) || safeGet('iq_v3_users', null);
      if (Array.isArray(users) && users.length > 0) {
        // Sanitize: remove any legacy plaintext password properties from memory/storage
        return users.map(u => {
          if (u.password) {
            const { password, ...clean } = u;
            return clean;
          }
          return u;
        });
      }
      return [];
    } catch (e) {
      console.warn('Failed to retrieve stored users:', e);
      return [];
    }
  }

  setStoredUsers(users) {
    // Ensure plaintext passwords are never persisted
    const sanitized = (users || []).map(u => {
      const { password, ...clean } = u;
      return clean;
    });
    safeSet(STORAGE_KEYS.USERS, sanitized);
    safeSet('iq_v3_users', sanitized);
  }

  getStoredSession() {
    try {
      let sessionStr = localStorage.getItem(this.sessionStorageKey) || 
                       sessionStorage.getItem(this.sessionStorageKey) ||
                       localStorage.getItem(this.legacySessionKey) ||
                       sessionStorage.getItem(this.legacySessionKey);

      if (sessionStr) {
        const parsed = JSON.parse(sessionStr);
        if (parsed && (parsed.token || parsed.access_token) && parsed.user && parsed.user.email) {
          if (isSessionExpired(parsed, 30)) {
            this.logout();
            return null;
          }
          return parsed;
        }
      }
      return null;
    } catch (e) {
      console.warn('Failed to read session:', e);
      return null;
    }
  }

  getStoredInvitations() {
    try {
      const invites = safeGet(STORAGE_KEYS.INVITATIONS, []);
      return Array.isArray(invites) ? invites : [];
    } catch (e) {
      console.warn('Failed to retrieve stored invitations:', e);
      return [];
    }
  }

  setStoredInvitations(invitations) {
    safeSet(STORAGE_KEYS.INVITATIONS, Array.isArray(invitations) ? invitations : []);
  }

  buildInviteUrl({ token, email }) {
    const params = new URLSearchParams();
    if (token) params.set('invite', token);
    if (email) params.set('email', String(email).trim().toLowerCase());
    const query = params.toString();

    if (typeof window !== 'undefined' && window.location) {
      const base = `${window.location.origin}${window.location.pathname}`;
      return `${base}${query ? `?${query}` : ''}#/register`;
    }
    return `https://inventoryiq.app/${query ? `?${query}` : ''}#/register`;
  }

  parseInviteParamsFromUrl() {
    if (typeof window === 'undefined' || !window.location) {
      return { inviteToken: '', email: '', isRegisterHash: false };
    }
    try {
      const searchParams = new URLSearchParams(window.location.search || '');
      const hash = window.location.hash || '';
      const hashQueryIdx = hash.indexOf('?');
      const hashParams = hashQueryIdx >= 0 ? new URLSearchParams(hash.slice(hashQueryIdx + 1)) : null;

      const inviteToken = (searchParams.get('invite') || hashParams?.get('invite') || '').trim();
      const email = (searchParams.get('email') || hashParams?.get('email') || '').trim().toLowerCase();
      return { inviteToken, email, isRegisterHash: hash.startsWith('#/register') };
    } catch {
      return { inviteToken: '', email: '', isRegisterHash: false };
    }
  }

  async createTeamInvitation({
    name,
    email,
    role = 'staff',
    organizationId,
    organizationName = '',
    organizationType = 'Retail Store / Shop',
    gstin = '',
    invitedBy = null,
    inviterRole = 'owner'
  }) {
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanRole = String(role || 'staff').trim().toLowerCase();
    const actorRole = String(inviterRole || 'owner').trim().toLowerCase();

    if (!cleanName || cleanName.length < 2) {
      return { success: false, message: 'Member name must be at least 2 characters long.' };
    }
    if (!isValidEmail(cleanEmail)) {
      return { success: false, message: 'Please enter a valid email address.' };
    }
    if (!['admin', 'manager', 'staff'].includes(cleanRole)) {
      return { success: false, message: 'Invited role must be admin, manager, or staff.' };
    }
    if (!['owner', 'admin'].includes(actorRole)) {
      return { success: false, message: 'Forbidden: Only an Owner or Admin can invite team members.' };
    }
    if (actorRole === 'admin' && cleanRole === 'admin') {
      return { success: false, message: 'Forbidden: Administrators cannot invite other Administrators.' };
    }

    const token = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `inv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    if (isSupabaseConfigured()) {
      try {
        let targetOrgId = organizationId;
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!targetOrgId || !uuidRegex.test(String(targetOrgId))) {
          const { data: ensured } = await supabase.rpc('ensure_owner_organization', {
            p_org_name: organizationName || 'My Store',
            p_org_type: organizationType || 'Retail Store / Shop',
            p_gstin: gstin || ''
          });
          if (ensured?.organization_id) {
            targetOrgId = ensured.organization_id;
          }
        }

        if (!targetOrgId || !uuidRegex.test(String(targetOrgId))) {
          return { success: false, message: 'Valid cloud organization membership is required before inviting team members.' };
        }

        const redirectTo = this.buildInviteUrl({ token, email: cleanEmail });

        try {
          const { data: fnData, error: fnErr } = await supabase.functions.invoke('admin-user-management', {
            body: {
              action: 'invite_member',
              organizationId: targetOrgId,
              inviteEmail: cleanEmail,
              newRole: cleanRole,
              name: cleanName,
              redirectTo
            }
          });
          if (!fnErr && fnData?.success && fnData?.token) {
            const inviteUrl = this.buildInviteUrl({ token: fnData.token, email: cleanEmail });
            return {
              success: true,
              token: fnData.token,
              inviteUrl,
              emailDispatched: Boolean(fnData.emailDispatched),
              invitation: fnData.invitation
            };
          }
        } catch (_) {
          // Fallback to RLS-protected insert when Edge Function isn't deployed
        }

        const { data: invRow, error: insertErr } = await supabase
          .from('organization_invitations')
          .insert({
            organization_id: targetOrgId,
            email: cleanEmail,
            role: cleanRole,
            token,
            invited_by: invitedBy
          })
          .select()
          .single();

        if (insertErr) {
          return { success: false, message: insertErr.message || 'Failed to create cloud invitation.' };
        }

        const inviteUrl = this.buildInviteUrl({ token, email: cleanEmail });
        return {
          success: true,
          token,
          inviteUrl,
          emailDispatched: false,
          invitation: invRow
        };
      } catch (err) {
        return { success: false, message: err.message || 'Failed to create invitation.' };
      }
    }

    if (import.meta.env.PROD) {
      return {
        success: false,
        message: 'Invitation service unavailable: Production Supabase database connection is not configured.'
      };
    }

    const existing = this.getStoredInvitations().filter(
      inv => !(inv.email === cleanEmail && inv.organizationId === organizationId && inv.status === 'Invited')
    );

    const newInvitation = {
      id: `inv_${token}`,
      token,
      organizationId: organizationId || 'default_shop',
      organizationName: organizationName || 'InventoryIQ Workspace',
      organizationType,
      gstin,
      name: cleanName,
      email: cleanEmail,
      role: cleanRole,
      status: 'Invited',
      invitedBy,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    };

    this.setStoredInvitations([...existing, newInvitation]);

    return {
      success: true,
      token,
      inviteUrl: this.buildInviteUrl({ token, email: cleanEmail }),
      emailDispatched: false,
      invitation: newInvitation
    };
  }

  async getInvitationDetails(token, email = '') {
    const cleanToken = String(token || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();

    if (isSupabaseConfigured() && cleanToken) {
      try {
        const { data, error } = await supabase.rpc('get_invitation_by_token', {
          p_token: cleanToken
        });
        if (!error && data?.valid) {
          return {
            valid: true,
            token: cleanToken,
            email: String(data.email || '').toLowerCase(),
            role: data.role || 'staff',
            organizationId: data.organization_id,
            organizationName: data.organization_name || 'Invited Organization',
            organizationType: data.organization_type || 'Retail Store / Shop',
            expiresAt: data.expires_at
          };
        }
      } catch (err) {
        console.warn('Invitation lookup error:', err.message);
      }
    }

    const now = Date.now();
    const invitations = this.getStoredInvitations();
    const match = invitations.find(inv => {
      if (inv.status !== 'Invited') return false;
      if (inv.expiresAt && new Date(inv.expiresAt).getTime() <= now) return false;
      if (cleanToken) return inv.token === cleanToken;
      if (cleanEmail) return String(inv.email || '').toLowerCase() === cleanEmail;
      return false;
    });

    if (!match) return { valid: false };

    return {
      valid: true,
      token: match.token,
      name: match.name || '',
      email: String(match.email || '').toLowerCase(),
      role: match.role || 'staff',
      organizationId: match.organizationId,
      organizationName: match.organizationName || 'Invited Organization',
      organizationType: match.organizationType || 'Retail Store / Shop',
      gstin: match.gstin || '',
      expiresAt: match.expiresAt
    };
  }

  async _resolveSupabaseUserProfile(supabaseUser, inviteToken = null) {
    const userProfile = {
      id: supabaseUser.id,
      organizationId: `shop_${supabaseUser.id}`,
      name: supabaseUser.user_metadata?.full_name || supabaseUser.email?.split('@')[0] || 'User',
      email: supabaseUser.email,
      role: 'owner',
      organizationName: supabaseUser.user_metadata?.organization_name || '',
      organizationType: supabaseUser.user_metadata?.organization_type || 'Retail Store / Shop',
      gstin: supabaseUser.user_metadata?.gstin || '',
      currency: 'INR',
      currencySymbol: '₹'
    };

    try {
      const { data: memberData } = await supabase
        .from('organization_members')
        .select('role, organization_id, organizations(name, organization_type, gstin)')
        .eq('user_id', supabaseUser.id)
        .maybeSingle();

      if (memberData) {
        userProfile.role = memberData.role || 'owner';
        userProfile.organizationId = memberData.organization_id;
        if (memberData.organizations) {
          userProfile.organizationName = memberData.organizations.name;
          userProfile.organizationType = memberData.organizations.organization_type;
          userProfile.gstin = memberData.organizations.gstin || '';
        }
        return userProfile;
      }

      const tokenToTry = inviteToken || supabaseUser.user_metadata?.invite_token || null;
      const { data: acceptData } = await supabase.rpc('accept_organization_invitation', {
        p_token: tokenToTry
      });

      if (acceptData?.accepted && acceptData.organization_id) {
        userProfile.role = acceptData.role || 'staff';
        userProfile.organizationId = acceptData.organization_id;
        userProfile.organizationName = acceptData.organization_name || userProfile.organizationName;
        userProfile.organizationType = acceptData.organization_type || userProfile.organizationType;
        userProfile.gstin = acceptData.gstin || userProfile.gstin;
        userProfile.acceptedInvite = true;
        return userProfile;
      }

      const { data: ownerData } = await supabase.rpc('ensure_owner_organization', {
        p_org_name: userProfile.organizationName || `${userProfile.name}'s Store`,
        p_org_type: userProfile.organizationType,
        p_gstin: userProfile.gstin
      });

      if (ownerData?.organization_id) {
        userProfile.role = ownerData.role || 'owner';
        userProfile.organizationId = ownerData.organization_id;
        userProfile.organizationName = ownerData.organization_name || userProfile.organizationName;
        userProfile.organizationType = ownerData.organization_type || userProfile.organizationType;
        userProfile.gstin = ownerData.gstin || userProfile.gstin;
      }
    } catch (dbErr) {
      console.warn('Profile/Org load notice:', dbErr.message);
    }

    return userProfile;
  }

  /**
   * Main Login Handler: Supabase Auth with TOTP MFA check (Fail Closed in Production)
   */
  async login({ email, password, rememberMe = true, inviteToken = null }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPass = String(password || '');

    if (!cleanEmail) {
      return { success: false, message: 'Email address is required.' };
    }
    if (!cleanPass) {
      return { success: false, message: 'Password is required.' };
    }

    // 1. SUPABASE AUTH (Production Mode)
    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password: cleanPass
        });

        if (error) {
          const isUnconfirmed = /email not confirmed/i.test(error.message || '');
          return {
            success: false,
            emailNotConfirmed: isUnconfirmed,
            message: isUnconfirmed
              ? 'Email not confirmed. Check your inbox (and spam folder) for your verification link, or click "Resend Confirmation Email" below.'
              : error.message
          };
        }

        const supabaseUser = data.user;
        if (!supabaseUser) {
          return { success: false, message: 'Authentication failed. Please verify your credentials.' };
        }

        // Check if MFA is enforced for this user
        const assurance = await mfaService.getAssuranceLevel();
        if (assurance.isEnrolled && assurance.nextLevel === 'aal2' && assurance.currentLevel === 'aal1') {
          const factors = await mfaService.listFactors();
          const verifiedTotp = factors.totp.find(f => f.status === 'verified');
          if (verifiedTotp) {
            return {
              success: true,
              requiresMFA: true,
              factorId: verifiedTotp.id,
              user: {
                id: supabaseUser.id,
                email: supabaseUser.email,
                name: supabaseUser.user_metadata?.full_name || cleanEmail
              }
            };
          }
        }

        // Fetch user profile and organization membership (auto-accepting pending invitations if any)
        const userProfile = await this._resolveSupabaseUserProfile(supabaseUser, inviteToken);

        // Register session in backend
        await sessionService.registerCurrentSession(supabaseUser);

        const sessionData = {
          user: userProfile,
          access_token: data.session.access_token,
          token: data.session.access_token,
          rememberMe: Boolean(rememberMe),
          loginTime: new Date().toISOString(),
          isSupabaseSession: true
        };

        this._persistSession(sessionData, rememberMe);
        return { success: true, session: sessionData, user: userProfile };
      } catch (err) {
        return { success: false, message: err.message || 'An error occurred during authentication.' };
      }
    }

    // 2. LOCAL TEST/DEVELOPMENT MODE (Fail closed in Production)
    if (import.meta.env.PROD) {
      return {
        success: false,
        message: 'Authentication service unavailable: Production Supabase database connection is not configured.'
      };
    }

    const allUsers = this.getStoredUsers();
    const matchedUser = allUsers.find(u => u.email && u.email.toLowerCase() === cleanEmail);

    if (!matchedUser) {
      return { success: false, message: 'No registered account found with this email. Please register first.' };
    }

    const isMatch = await verifyPassword(cleanPass, matchedUser);
    if (!isMatch) {
      return { success: false, message: 'Incorrect password. Please verify your credentials and try again.' };
    }

    const cleanUser = {
      id: matchedUser.id,
      organizationId: matchedUser.organizationId || `shop_${matchedUser.id}`,
      name: matchedUser.name,
      email: matchedUser.email,
      role: matchedUser.role || 'owner',
      organizationName: matchedUser.organizationName || matchedUser.businessName || '',
      businessName: matchedUser.businessName || matchedUser.organizationName || '',
      organizationType: matchedUser.organizationType || 'Retail Store / Shop',
      gstin: matchedUser.gstin || '',
      phone: matchedUser.phone || '',
      currency: matchedUser.currency || 'INR',
      currencySymbol: matchedUser.currencySymbol || '₹'
    };

    if (inviteToken) {
      const inviteDetails = await this.getInvitationDetails(inviteToken, cleanEmail);
      if (inviteDetails?.valid && inviteDetails.email === cleanEmail) {
        cleanUser.organizationId = inviteDetails.organizationId;
        cleanUser.organizationName = inviteDetails.organizationName || cleanUser.organizationName;
        cleanUser.businessName = inviteDetails.organizationName || cleanUser.businessName;
        cleanUser.organizationType = inviteDetails.organizationType || cleanUser.organizationType;
        cleanUser.role = inviteDetails.role;
        const updatedUsers = allUsers.map(u =>
          u.email && u.email.toLowerCase() === cleanEmail
            ? {
                ...u,
                organizationId: cleanUser.organizationId,
                organizationName: cleanUser.organizationName,
                businessName: cleanUser.businessName,
                organizationType: cleanUser.organizationType,
                role: cleanUser.role
              }
            : u
        );
        this.setStoredUsers(updatedUsers);
        const updatedInvites = this.getStoredInvitations().map(inv =>
          inv.token === inviteDetails.token ? { ...inv, status: 'Accepted', acceptedAt: new Date().toISOString() } : inv
        );
        this.setStoredInvitations(updatedInvites);
      }
    }

    const sessionData = {
      user: cleanUser,
      token: generateSessionToken(),
      rememberMe: Boolean(rememberMe),
      loginTime: new Date().toISOString()
    };

    this._persistSession(sessionData, rememberMe);
    return { success: true, session: sessionData, user: cleanUser };
  }

  _persistSession(sessionData, rememberMe) {
    try {
      const sessStr = JSON.stringify(sessionData);
      if (rememberMe) {
        localStorage.setItem(this.sessionStorageKey, sessStr);
        localStorage.setItem(this.legacySessionKey, sessStr);
        sessionStorage.removeItem(this.sessionStorageKey);
        sessionStorage.removeItem(this.legacySessionKey);
      } else {
        sessionStorage.setItem(this.sessionStorageKey, sessStr);
        sessionStorage.setItem(this.legacySessionKey, sessStr);
        localStorage.removeItem(this.sessionStorageKey);
        localStorage.removeItem(this.legacySessionKey);
      }
    } catch (e) {
      console.warn('Unable to persist session storage:', e);
    }
  }

  /**
   * Complete MFA step during sign in
   */
  async verifyLoginMFA({ factorId, code }) {
    const result = await mfaService.verifyChallenge({ factorId, code });
    if (!result.success) {
      return result;
    }

    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session) {
      return { success: false, message: 'Session restoration failed following MFA verification.' };
    }

    const user = sessionData.session.user;
    await sessionService.registerCurrentSession(user);

    const userProfile = await this._resolveSupabaseUserProfile(user);

    const newSession = {
      user: userProfile,
      access_token: sessionData.session.access_token,
      token: sessionData.session.access_token,
      rememberMe: true,
      loginTime: new Date().toISOString(),
      isSupabaseSession: true,
      mfaVerified: true
    };

    this._persistSession(newSession, true);
    return { success: true, user: userProfile, session: newSession };
  }

  /**
   * Registration Handler
   */
  async register({
    fullName,
    email,
    password,
    organizationName,
    organizationType = 'Retail Store / Shop',
    gstin = '',
    inviteToken = null
  }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanName = String(fullName || '').trim();
    const cleanPass = String(password || '');
    let cleanOrgName = String(organizationName || '').trim();
    let cleanOrgType = String(organizationType || '').trim() || 'Retail Store / Shop';
    let cleanGstin = String(gstin || '').trim().toUpperCase();

    if (!cleanName || cleanName.length < 2) {
      return { success: false, message: 'Full Name must be at least 2 characters long.' };
    }
    if (!isValidEmail(cleanEmail)) {
      return { success: false, message: 'Please enter a valid email address (e.g. name@company.com).' };
    }

    const matchedInvite = await this.getInvitationDetails(inviteToken, cleanEmail);
    if (matchedInvite?.valid && matchedInvite.email && matchedInvite.email !== cleanEmail) {
      return {
        success: false,
        message: `This invitation was issued for ${matchedInvite.email}. Please register using that invited email address.`
      };
    }

    if (matchedInvite?.valid) {
      cleanOrgName = matchedInvite.organizationName || cleanOrgName || 'Invited Organization';
      cleanOrgType = matchedInvite.organizationType || cleanOrgType;
      cleanGstin = matchedInvite.gstin || cleanGstin;
    }

    if (!cleanOrgName || cleanOrgName.length < 2) {
      return { success: false, message: 'Please enter your Organization or Business Name.' };
    }
    if (cleanGstin && !isValidGSTIN(cleanGstin)) {
      return { success: false, message: 'GSTIN must follow the standard 15-character format (e.g. 07AAAAA0000A1Z5).' };
    }

    const passCheck = validatePasswordPolicy(cleanPass);
    if (!passCheck.valid) {
      return { success: false, message: passCheck.message };
    }

    // 1. SUPABASE REGISTRATION
    if (isSupabaseConfigured()) {
      try {
        const emailRedirectTo = (typeof window !== 'undefined' && window.location)
          ? `${window.location.origin}${window.location.pathname}`
          : undefined;

        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password: cleanPass,
          options: {
            ...(emailRedirectTo ? { emailRedirectTo } : {}),
            data: {
              full_name: cleanName,
              organization_name: cleanOrgName,
              organization_type: cleanOrgType,
              gstin: cleanGstin,
              ...(matchedInvite?.valid && matchedInvite.token ? { invite_token: matchedInvite.token } : {})
            }
          }
        });

        if (error) {
          const isUnconfirmed = /email not confirmed/i.test(error.message || '');
          return {
            success: false,
            emailNotConfirmed: isUnconfirmed,
            message: isUnconfirmed
              ? 'Email not confirmed. Check your inbox (and spam folder) for your verification link, or click "Resend Confirmation Email" below.'
              : error.message
          };
        }

        let resolvedRole = matchedInvite?.valid ? matchedInvite.role : 'owner';
        let resolvedOrgId = matchedInvite?.valid ? matchedInvite.organizationId : null;

        if (data.session && data.user) {
          const profile = await this._resolveSupabaseUserProfile(data.user, matchedInvite?.token || inviteToken);
          resolvedRole = profile.role;
          resolvedOrgId = profile.organizationId;
        }

        return {
          success: true,
          user: {
            id: data.user?.id,
            email: cleanEmail,
            name: cleanName,
            role: resolvedRole,
            organizationId: resolvedOrgId,
            organizationName: cleanOrgName
          },
          joinedInvite: Boolean(matchedInvite?.valid),
          requiresEmailConfirmation: !data.session
        };
      } catch (err) {
        return { success: false, message: err.message || 'Registration failed.' };
      }
    }

    // 2. LOCAL TEST/DEVELOPMENT REGISTRATION (Fail closed in Production)
    if (import.meta.env.PROD) {
      return {
        success: false,
        message: 'Registration service unavailable: Production Supabase database connection is not configured.'
      };
    }

    const allUsers = this.getStoredUsers();
    const exists = allUsers.some(u => u.email && u.email.toLowerCase() === cleanEmail);
    if (exists) {
      return { success: false, message: 'An account with this email already exists. Please sign in.' };
    }

    const { hash, salt, iterations } = await derivePasswordHash(cleanPass);

    const orgId = matchedInvite?.valid
      ? matchedInvite.organizationId
      : ((typeof crypto !== 'undefined' && crypto.randomUUID)
        ? `org_${crypto.randomUUID()}`
        : `org_${Date.now()}_${Math.floor(Math.random() * 1000)}`);

    const assignedRole = matchedInvite?.valid ? matchedInvite.role : 'owner';

    const newUser = {
      id: Date.now(),
      organizationId: orgId,
      name: cleanName,
      email: cleanEmail,
      passwordHash: hash,
      salt,
      iterations,
      role: assignedRole,
      organizationName: cleanOrgName,
      businessName: cleanOrgName,
      organizationType: cleanOrgType,
      gstin: cleanGstin,
      phone: '',
      currency: 'INR',
      currencySymbol: '₹',
      createdAt: new Date().toISOString()
    };

    const updatedUsers = [...allUsers, newUser];
    this.setStoredUsers(updatedUsers);

    if (matchedInvite?.valid) {
      const updatedInvites = this.getStoredInvitations().map(inv =>
        inv.token === matchedInvite.token
          ? { ...inv, status: 'Accepted', acceptedAt: new Date().toISOString() }
          : inv
      );
      this.setStoredInvitations(updatedInvites);
    }

    const { passwordHash, salt: _s, iterations: _it, ...safeUser } = newUser;
    return {
      success: true,
      user: safeUser,
      joinedInvite: Boolean(matchedInvite?.valid)
    };
  }

  /**
   * Resend Supabase signup confirmation email
   */
  async resendConfirmationEmail(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return { success: false, message: 'Please enter a valid email address first.' };
    }
    if (!isSupabaseConfigured()) {
      return { success: false, message: 'Cloud authentication service is not configured.' };
    }

    try {
      const emailRedirectTo = (typeof window !== 'undefined' && window.location)
        ? `${window.location.origin}${window.location.pathname}`
        : undefined;

      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: emailRedirectTo ? { emailRedirectTo } : undefined
      });

      if (error) {
        return { success: false, message: error.message };
      }
      return {
        success: true,
        message: `Confirmation email sent to ${cleanEmail}. Check your inbox and spam folder.`
      };
    } catch (err) {
      return { success: false, message: err.message || 'Unable to resend confirmation email.' };
    }
  }

  /**
   * Secure Password Reset Request (Supabase Auth / Non-Enumerating Generic Response)
   */
  async requestPasswordReset(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      return { success: false, message: 'Please enter a valid registered email address.' };
    }

    if (isSupabaseConfigured()) {
      try {
        const redirectUrl = typeof window !== 'undefined'
          ? `${window.location.origin}${window.location.pathname}#/reset-password`
          : undefined;

        await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: redirectUrl
        });
      } catch (err) {
        // Suppress backend error to prevent email enumeration attacks
      }

      // Always return uniform generic response (OWASP Anti-Enumeration Principle)
      return {
        success: true,
        message: 'If an account exists with this email, password reset instructions have been sent.'
      };
    }

    if (import.meta.env.PROD) {
      return {
        success: false,
        message: 'Password recovery unavailable: Production database connection is not configured.'
      };
    }

    // Local fallback: Generic non-enumerating response (requires Supabase for actual email delivery)
    return {
      success: true,
      message: 'If an account exists with this email, password reset instructions have been sent.'
    };
  }

  /**
   * Password Reset Completion
   */
  async resetPassword({ newPassword, confirmPassword }) {
    const cleanPass = String(newPassword || '');
    const cleanConfirm = String(confirmPassword || '');

    const passCheck = validatePasswordPolicy(cleanPass);
    if (!passCheck.valid) {
      return { success: false, message: passCheck.message };
    }

    if (cleanPass !== cleanConfirm) {
      return { success: false, message: 'Passwords do not match. Please re-enter identical passwords.' };
    }

    if (isSupabaseConfigured()) {
      try {
        const { error } = await supabase.auth.updateUser({ password: cleanPass });
        if (error) throw error;
        return { success: true, message: 'Password has been updated successfully.' };
      } catch (err) {
        return { success: false, message: err.message || 'Failed to update password.' };
      }
    }

    return {
      success: false,
      message: 'Password reset requires an active cloud authentication recovery link from your email.'
    };
  }

  /**
   * In-App Password Change
   */
  async changePassword({ user, currentPassword, newPassword }) {
    if (!user || !user.email) {
      return { success: false, message: 'You must be logged in to change your password.' };
    }

    const cleanCurrent = String(currentPassword || '');
    const cleanNew = String(newPassword || '');

    const passCheck = validatePasswordPolicy(cleanNew);
    if (!passCheck.valid) {
      return { success: false, message: passCheck.message };
    }

    if (isSupabaseConfigured()) {
      try {
        // Re-authenticate user before allowing password change
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: user.email,
          password: cleanCurrent
        });
        if (signInErr) {
          return { success: false, message: 'Current password is incorrect.' };
        }

        const { error: updateErr } = await supabase.auth.updateUser({ password: cleanNew });
        if (updateErr) throw updateErr;

        return { success: true, message: 'Master password changed successfully.' };
      } catch (err) {
        return { success: false, message: err.message || 'Password update failed.' };
      }
    }

    const allUsers = this.getStoredUsers();
    const currentUserRecord = allUsers.find(u => u.email && u.email.toLowerCase() === user.email.toLowerCase());

    if (!currentUserRecord) {
      return { success: false, message: 'Account not found.' };
    }

    const isMatch = await verifyPassword(cleanCurrent, currentUserRecord);
    if (!isMatch) {
      return { success: false, message: 'Current password is incorrect.' };
    }

    const { hash, salt, iterations } = await derivePasswordHash(cleanNew);

    const updatedUsers = allUsers.map(u => {
      if (u.email && u.email.toLowerCase() === user.email.toLowerCase()) {
        const { password: _legacyPass, ...rest } = u;
        return {
          ...rest,
          passwordHash: hash,
          salt,
          iterations,
          passwordUpdatedAt: new Date().toISOString()
        };
      }
      return u;
    });

    this.setStoredUsers(updatedUsers);
    return { success: true };
  }

  updateUserProfile(currentUser, profileData) {
    if (!currentUser || !currentUser.email) return currentUser;

    const updated = {
      ...currentUser,
      ...profileData
    };

    const allUsers = this.getStoredUsers();
    const updatedUsers = allUsers.map(u =>
      u.email.toLowerCase() === currentUser.email.toLowerCase() ? { ...u, ...profileData } : u
    );
    this.setStoredUsers(updatedUsers);

    const sess = this.getStoredSession();
    if (sess) {
      sess.user = updated;
      this._persistSession(sess, sess.rememberMe !== false);
    }

    return updated;
  }

  async logout() {
    try {
      if (isSupabaseConfigured()) {
        await supabase.auth.signOut();
      }
    } catch (e) {
      console.warn('Supabase sign-out error:', e);
    }

    try {
      localStorage.removeItem(this.sessionStorageKey);
      localStorage.removeItem(this.legacySessionKey);
      sessionStorage.removeItem(this.sessionStorageKey);
      sessionStorage.removeItem(this.legacySessionKey);
      storageService.clearMemoryCache();
    } catch (e) {
      console.warn('Logout cleanup error:', e);
    }
  }

  /**
   * Permanently deletes the signed-in user's account and database details.
   */
  async deleteAccount({ user, shopId, confirmationText }) {
    if (!user || !user.email) {
      return { success: false, message: 'No authenticated user account found.' };
    }
    if (String(confirmationText || '').trim() !== 'DELETE') {
      return { success: false, message: 'Please type "DELETE" in all caps to confirm account deletion.' };
    }

    const cleanEmail = String(user.email).trim().toLowerCase();
    const userRole = String(user.role || 'owner').trim().toLowerCase();
    const targetOrgId = user.organizationId || shopId;

    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase.functions.invoke('delete-account', {
          body: { confirmation: 'DELETE' }
        });

        if (error || !data?.success) {
          return {
            success: false,
            message: data?.error || error?.message || 'Unable to delete cloud account from Supabase. Please try again.'
          };
        }
      } catch (err) {
        return {
          success: false,
          message: err.message || 'Cloud account deletion failed.'
        };
      }
    } else if (import.meta.env.PROD) {
      return {
        success: false,
        message: 'Account deletion unavailable: Production Supabase database connection is not configured.'
      };
    }

    // Remove local user credentials & pending invitations associated with this account
    try {
      const remainingUsers = this.getStoredUsers().filter(
        u => String(u.id) !== String(user.id) && String(u.email || '').toLowerCase() !== cleanEmail
      );
      this.setStoredUsers(remainingUsers);

      const remainingInvites = this.getStoredInvitations().filter(inv => {
        if (userRole === 'owner' && targetOrgId && String(inv.organizationId) === String(targetOrgId)) {
          return false;
        }
        return String(inv.email || '').toLowerCase() !== cleanEmail;
      });
      this.setStoredInvitations(remainingInvites);
    } catch (cleanupErr) {
      console.warn('Local credential cleanup notice:', cleanupErr);
    }

    // Clear active session & Supabase auth token from browser storage
    try {
      if (isSupabaseConfigured()) {
        await supabase.auth.signOut().catch(() => {});
      }
      localStorage.removeItem(this.sessionStorageKey);
      localStorage.removeItem(this.legacySessionKey);
      localStorage.removeItem('iq_sb_auth_token');
      sessionStorage.removeItem(this.sessionStorageKey);
      sessionStorage.removeItem(this.legacySessionKey);
      storageService.clearMemoryCache();
    } catch (e) {
      console.warn('Session cleanup error during account deletion:', e);
    }

    return {
      success: true,
      deletedOwnerWorkspace: userRole === 'owner'
    };
  }

  // Session Management Delegators
  async getSessions(user) {
    return await sessionService.getActiveSessions(user);
  }

  async revokeSession(id) {
    return await sessionService.revokeSession(id);
  }

  async revokeAllOtherSessions(currentId) {
    return await sessionService.revokeAllOtherSessions(currentId);
  }
}

export const authService = new AuthService();
