-- SW-538: plans.product_id is a foreign key (RESTRICT) without an index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS plans_product_id_idx ON public.plans (product_id);
