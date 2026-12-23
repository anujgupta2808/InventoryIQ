-- ============================================================================
-- Optimize RLS Policies (Eliminate Duplicate Permissive SELECT Policies) &
-- Add Covering Indexes for Account Deletion & Cascade Queries
-- ============================================================================

-- 1. Fix multiple_permissive_policies on public.licenses
DROP POLICY IF EXISTS "Only Owners can manage organization license" ON public.licenses;

CREATE POLICY "Only Owners can insert organization license"
    ON public.licenses FOR INSERT TO authenticated
    WITH CHECK (public.get_org_role(organization_id) = 'owner');

CREATE POLICY "Only Owners can update organization license"
    ON public.licenses FOR UPDATE TO authenticated
    USING (public.get_org_role(organization_id) = 'owner')
    WITH CHECK (public.get_org_role(organization_id) = 'owner');

CREATE POLICY "Only Owners can delete organization license"
    ON public.licenses FOR DELETE TO authenticated
    USING (public.get_org_role(organization_id) = 'owner');

-- 2. Fix multiple_permissive_policies on public.suppliers
DROP POLICY IF EXISTS "Authorized roles can manage suppliers" ON public.suppliers;

CREATE POLICY "Authorized roles can insert suppliers"
    ON public.suppliers FOR INSERT TO authenticated
    WITH CHECK (
        public.is_org_member(organization_id)
        AND public.get_org_role(organization_id) IN ('owner', 'admin', 'manager')
    );

CREATE POLICY "Authorized roles can update suppliers"
    ON public.suppliers FOR UPDATE TO authenticated
    USING (
        public.is_org_member(organization_id)
        AND public.get_org_role(organization_id) IN ('owner', 'admin', 'manager')
    )
    WITH CHECK (
        public.is_org_member(organization_id)
        AND public.get_org_role(organization_id) IN ('owner', 'admin', 'manager')
    );

CREATE POLICY "Authorized roles can delete suppliers"
    ON public.suppliers FOR DELETE TO authenticated
    USING (
        public.is_org_member(organization_id)
        AND public.get_org_role(organization_id) IN ('owner', 'admin', 'manager')
    );

-- 3. Add covering indexes for foreign keys (speeds up cascading deletes & lookups)
CREATE INDEX IF NOT EXISTS idx_org_members_user_id ON public.organization_members (user_id);
CREATE INDEX IF NOT EXISTS idx_org_invitations_org_id ON public.organization_invitations (organization_id);
CREATE INDEX IF NOT EXISTS idx_org_invitations_invited_by ON public.organization_invitations (invited_by);
CREATE INDEX IF NOT EXISTS idx_devices_user_id ON public.devices (user_id);
CREATE INDEX IF NOT EXISTS idx_security_events_user_id ON public.security_events (user_id);
CREATE INDEX IF NOT EXISTS idx_security_events_org_id ON public.security_events (organization_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON public.sale_items (sale_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase_id ON public.purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS idx_customers_org_id ON public.customers (organization_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_org_id ON public.suppliers (organization_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON public.audit_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_sales_created_by ON public.sales (created_by);
CREATE INDEX IF NOT EXISTS idx_purchases_created_by ON public.purchases (created_by);
CREATE INDEX IF NOT EXISTS idx_payments_created_by ON public.payments (created_by);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_by ON public.stock_movements (created_by);
