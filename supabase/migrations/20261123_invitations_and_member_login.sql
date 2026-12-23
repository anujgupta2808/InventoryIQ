-- ============================================================================
-- InventoryIQ — Invited Member Onboarding & Organization Bootstrap Migration
-- Enables invited team members to accept invitations securely and join the
-- inviting organization with their exact assigned role.
-- ============================================================================

-- 1. Allow invite-acceptance RPC to bypass manual-insert check on organization_members
--    ONLY when executing via trusted SECURITY DEFINER function with a valid invite token.
CREATE OR REPLACE FUNCTION public.prevent_role_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_role TEXT;
    existing_count INT;
BEGIN
    -- Trusted internal invitation acceptance path
    IF current_setting('app.accepting_invite', true) = 'true' THEN
        RETURN NEW;
    END IF;

    SELECT COUNT(*) INTO existing_count
    FROM public.organization_members om
    WHERE om.organization_id = NEW.organization_id;

    -- Bootstrap: if organization has 0 members, assign first user as owner
    IF existing_count = 0 THEN
        NEW.role := 'owner';
        RETURN NEW;
    END IF;

    SELECT role INTO caller_role
    FROM public.organization_members om
    WHERE om.organization_id = NEW.organization_id
    AND om.user_id = auth.uid();

    IF caller_role IS NULL THEN
        RAISE EXCEPTION 'Access denied: Must be an authorized organization member.';
    END IF;

    IF caller_role NOT IN ('owner', 'admin') THEN
        RAISE EXCEPTION 'Forbidden: Role "%" is not permitted to manage members.', caller_role;
    END IF;

    IF caller_role = 'admin' THEN
        IF NEW.role IN ('owner', 'admin') THEN
            RAISE EXCEPTION 'Forbidden: Administrators cannot assign owner or admin roles.';
        END IF;
        IF TG_OP = 'UPDATE' AND OLD.role IN ('owner', 'admin') THEN
            RAISE EXCEPTION 'Forbidden: Administrators cannot modify owner or admin records.';
        END IF;
    END IF;

    IF NEW.role = 'owner' AND caller_role != 'owner' THEN
        RAISE EXCEPTION 'Forbidden: Only the organization owner can grant the owner role.';
    END IF;

    RETURN NEW;
END;
$$;

-- 2. Lookup pending invitation safely by token (for pre-filling registration UI)
CREATE OR REPLACE FUNCTION public.get_invitation_by_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_inv RECORD;
BEGIN
    SELECT
        i.email,
        i.role,
        i.organization_id,
        i.expires_at,
        o.name AS organization_name,
        o.organization_type
    INTO v_inv
    FROM public.organization_invitations i
    JOIN public.organizations o ON o.id = i.organization_id
    WHERE i.token = p_token
      AND i.expires_at > timezone('utc'::text, now())
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('valid', false);
    END IF;

    RETURN jsonb_build_object(
        'valid', true,
        'email', v_inv.email,
        'role', v_inv.role,
        'organization_id', v_inv.organization_id,
        'organization_name', v_inv.organization_name,
        'organization_type', v_inv.organization_type,
        'expires_at', v_inv.expires_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_invitation_by_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_invitation_by_token(TEXT) TO anon, authenticated;

-- 3. Accept invitation upon authenticated sign-in / sign-up
CREATE OR REPLACE FUNCTION public.accept_organization_invitation(p_token TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID;
    v_user_email TEXT;
    v_inv RECORD;
    v_org RECORD;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'Authentication required');
    END IF;

    SELECT email INTO v_user_email FROM auth.users WHERE id = v_user_id;
    IF v_user_email IS NULL THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'User email not found');
    END IF;

    IF p_token IS NOT NULL AND length(trim(p_token)) > 0 THEN
        SELECT * INTO v_inv
        FROM public.organization_invitations
        WHERE token = trim(p_token)
          AND LOWER(email) = LOWER(v_user_email)
          AND expires_at > timezone('utc'::text, now())
        ORDER BY created_at DESC
        LIMIT 1;
    ELSE
        SELECT * INTO v_inv
        FROM public.organization_invitations
        WHERE LOWER(email) = LOWER(v_user_email)
          AND expires_at > timezone('utc'::text, now())
        ORDER BY created_at DESC
        LIMIT 1;
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'No matching active invitation found');
    END IF;

    PERFORM set_config('app.accepting_invite', 'true', true);

    INSERT INTO public.organization_members (organization_id, user_id, role)
    VALUES (v_inv.organization_id, v_user_id, v_inv.role)
    ON CONFLICT (organization_id, user_id) DO NOTHING;

    DELETE FROM public.organization_invitations
    WHERE id = v_inv.id;

    SELECT name, organization_type, gstin INTO v_org
    FROM public.organizations
    WHERE id = v_inv.organization_id;

    RETURN jsonb_build_object(
        'accepted', true,
        'organization_id', v_inv.organization_id,
        'organization_name', COALESCE(v_org.name, ''),
        'organization_type', COALESCE(v_org.organization_type, 'Retail Store / Shop'),
        'gstin', COALESCE(v_org.gstin, ''),
        'role', v_inv.role
    );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_organization_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accept_organization_invitation(TEXT) TO authenticated;

-- 4. Bootstrap owner organization if an authenticated owner has no membership yet
CREATE OR REPLACE FUNCTION public.ensure_owner_organization(
    p_org_name TEXT,
    p_org_type TEXT DEFAULT 'Retail Store / Shop',
    p_gstin TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID;
    v_existing RECORD;
    v_new_org_id UUID;
    v_clean_name TEXT;
    v_clean_type TEXT;
    v_slug TEXT;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT om.organization_id, om.role, o.name, o.organization_type, o.gstin
    INTO v_existing
    FROM public.organization_members om
    JOIN public.organizations o ON o.id = om.organization_id
    WHERE om.user_id = v_user_id
    LIMIT 1;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'organization_id', v_existing.organization_id,
            'organization_name', v_existing.name,
            'organization_type', v_existing.organization_type,
            'gstin', COALESCE(v_existing.gstin, ''),
            'role', v_existing.role
        );
    END IF;

    v_clean_name := COALESCE(NULLIF(trim(p_org_name), ''), 'My Store');
    v_clean_type := COALESCE(NULLIF(trim(p_org_type), ''), 'Retail Store / Shop');
    v_slug := regexp_replace(lower(v_clean_name), '[^a-z0-9]+', '-', 'g');
    v_slug := trim(both '-' from v_slug);
    IF v_slug = '' THEN
        v_slug := 'store';
    END IF;
    v_slug := v_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

    INSERT INTO public.organizations (name, slug, organization_type, gstin)
    VALUES (
        v_clean_name,
        v_slug,
        v_clean_type,
        NULLIF(trim(p_gstin), '')
    )
    RETURNING id INTO v_new_org_id;

    INSERT INTO public.organization_members (organization_id, user_id, role)
    VALUES (v_new_org_id, v_user_id, 'owner');

    RETURN jsonb_build_object(
        'organization_id', v_new_org_id,
        'organization_name', v_clean_name,
        'organization_type', v_clean_type,
        'gstin', COALESCE(trim(p_gstin), ''),
        'role', 'owner'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_owner_organization(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ensure_owner_organization(TEXT, TEXT, TEXT) TO authenticated;

-- 5. Pin search_path on security-definer helpers from initial migration
ALTER FUNCTION public.is_org_member(UUID) SET search_path = public;
ALTER FUNCTION public.get_org_role(UUID) SET search_path = public;
ALTER FUNCTION public.handle_new_user() SET search_path = public;
ALTER FUNCTION public.create_sale_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, JSONB, NUMERIC, NUMERIC, NUMERIC, TEXT) SET search_path = public;
