"""One-time compatibility for the private fork's original billing columns."""

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection


def prepare_private_upgrade(conn: Connection) -> None:
    """Run in the startup transaction before upstream creates the new price field."""
    inspector = inspect(conn)
    tables = set(inspector.get_table_names())
    for table in ("model_mappings", "model_mapping_providers"):
        if table not in tables:
            continue
        columns = {c["name"] for c in inspector.get_columns(table)}
        if "cache_creation_price" not in columns or "cache_creation_input_price" in columns:
            continue
        # This deployment used flat Anthropic rates. A mixed or tiered legacy
        # catalog requires an explicit conversion instead of guessing prices.
        if table == "model_mapping_providers":
            unsupported = conn.execute(text("""
                SELECT count(*) FROM model_mapping_providers AS m
                JOIN service_providers AS p ON p.id = m.provider_id
                WHERE m.cache_billing_enabled AND
                    (p.protocol <> 'anthropic' OR m.billing_mode = 'token_tiered')
            """)).scalar_one()
        else:
            unsupported = conn.execute(text("""
                SELECT count(*) FROM model_mappings WHERE cache_billing_enabled
            """)).scalar_one()
        if unsupported:
            raise RuntimeError(f"Review legacy cache rates in {table} before upgrading")
        # Keep the old values available for audit, including any zero overrides.
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN legacy_cache_write_price NUMERIC(12,4)"))
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN legacy_cache_read_price NUMERIC(12,4)"))
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN cache_creation_input_price NUMERIC(12,4)"))
        conn.execute(text(f"""
            UPDATE {table} SET
                legacy_cache_write_price = cached_input_price,
                legacy_cache_read_price = cached_output_price,
                cache_creation_input_price = COALESCE(cache_creation_price, cached_input_price, input_price),
                cached_input_price = COALESCE(cached_output_price, output_price),
                cached_output_price = NULL
            WHERE cache_billing_enabled
        """))
