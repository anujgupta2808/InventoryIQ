-- ============================================================================
-- Harden Function Execute Privileges (Revoke Anon/Public Access on Privileged RPCs & Triggers)
-- ============================================================================

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_role_escalation() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.accept_organization_invitation(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_organization_invitation(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.ensure_owner_organization(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_owner_organization(TEXT, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.create_sale_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, JSONB, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sale_atomic(UUID, TEXT, TEXT, TEXT, TEXT, UUID, JSONB, NUMERIC, NUMERIC, NUMERIC, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.is_org_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_org_member(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.get_org_role(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_role(UUID) TO authenticated;
