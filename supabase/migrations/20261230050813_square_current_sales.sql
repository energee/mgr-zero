-- Keep period and source-line predicates below current-revision lookups.
-- Replacing the private view preserves its columns, ownership and grants.
CREATE OR REPLACE VIEW private.pos_current_sales AS
WITH facts AS NOT MATERIALIZED (
  SELECT s.*, s.source_version AS order_version, 1::bigint AS revision_rank
  FROM public.pos_sales s
  WHERE s.source_version = coalesce(
    (SELECT max(o.source_version) FROM private.square_order_snapshots o
      WHERE o.connection_id = s.connection_id AND o.external_order_id = s.external_order_id),
    (SELECT max(v.source_version) FROM public.pos_sales v
      WHERE v.connection_id = s.connection_id AND v.external_order_id = s.external_order_id))
    AND NOT EXISTS (
      SELECT 1 FROM public.pos_sales n
      WHERE n.connection_id = s.connection_id AND n.external_order_id = s.external_order_id
        AND n.fact_kind = s.fact_kind AND n.external_line_id = s.external_line_id
        AND n.source_version > s.source_version)
)
SELECT f.*, f.fact_status = 'accepted' AND (f.fact_kind = 'sale' OR coalesce((
  SELECT (
    SELECT coalesce(sum(r.qty), 0) FROM facts r
    WHERE r.connection_id = f.connection_id AND r.fact_kind = 'return' AND r.fact_status = 'accepted'
      AND r.source_order_id = f.source_order_id AND r.source_line_id = f.source_line_id
  ) <= src.qty
  FROM facts src
  WHERE src.connection_id = f.connection_id AND src.external_order_id = f.source_order_id
    AND src.fact_kind = 'sale' AND src.external_line_id = f.source_line_id AND src.fact_status = 'accepted'
    AND src.external_variation_id = f.external_variation_id
), false)) AS contributes
FROM facts f;

CREATE INDEX pos_sales_return_source_idx ON public.pos_sales (connection_id, source_order_id, source_line_id)
WHERE fact_kind = 'return';
