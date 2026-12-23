-- ============================================================================
-- InventoryIQ Platform Licensing & Device Registry Migration
-- Stores account-level shop licenses and registered POS/terminal devices
-- without storing operational shop inventory or transaction records.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.licenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    plan TEXT NOT NULL DEFAULT 'standard' CHECK (plan IN ('trial', 'standard', 'pro', 'enterprise')),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'SUSPENDED', 'REVOKED')),
    max_devices INTEGER NOT NULL DEFAULT 5 CHECK (max_devices >= 1),
    valid_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT unique_org_license UNIQUE (organization_id)
);

CREATE TABLE IF NOT EXISTS public.devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT 'Browser Terminal',
    platform TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'BLOCKED', 'REVOKED')),
    last_seen TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT unique_org_device UNIQUE (organization_id, device_id)
);

ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view their organization license"
    ON public.licenses FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));

CREATE POLICY "Only Owners can manage organization license"
    ON public.licenses FOR ALL TO authenticated
    USING (public.get_org_role(organization_id) = 'owner')
    WITH CHECK (public.get_org_role(organization_id) = 'owner');

CREATE POLICY "Org members can view registered devices"
    ON public.devices FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));

CREATE POLICY "Org members can register their own device"
    ON public.devices FOR INSERT TO authenticated
    WITH CHECK (
        public.is_org_member(organization_id)
        AND (user_id IS NULL OR user_id = (select auth.uid()))
    );

CREATE POLICY "Owners and Admins can manage devices"
    ON public.devices FOR UPDATE TO authenticated
    USING (
        public.is_org_member(organization_id)
        AND (
            public.get_org_role(organization_id) IN ('owner', 'admin')
            OR user_id = (select auth.uid())
        )
    )
    WITH CHECK (
        public.is_org_member(organization_id)
        AND (
            public.get_org_role(organization_id) IN ('owner', 'admin')
            OR user_id = (select auth.uid())
        )
    );

CREATE POLICY "Owners and Admins can delete devices"
    ON public.devices FOR DELETE TO authenticated
    USING (
        public.is_org_member(organization_id)
        AND public.get_org_role(organization_id) IN ('owner', 'admin')
    );

CREATE INDEX IF NOT EXISTS idx_devices_org_status ON public.devices (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_licenses_org_status ON public.licenses (organization_id, status);
