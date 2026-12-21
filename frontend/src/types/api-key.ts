/**
 * API Key Related Type Definitions
 * Corresponds to backend api_keys table
 */

/** API Key Entity */
export interface ApiKey {
  id: number;
  key_name: string;
  key_value: string;          // Sanitized in lists, fully returned on creation
  is_active: boolean;
  record_details: boolean;    // Whether to record request detail payload (bodies & headers)
  is_mcp_admin: boolean;      // Whether this key is granted MCP admin capability
  created_at: string;
  last_used_at?: string | null;
  // Period costs (USD)
  daily_cost?: number | null;
  weekly_cost?: number | null;
  monthly_cost?: number | null;
  // Spending limits (USD), null = no limit
  daily_cost_limit?: number | null;
  weekly_cost_limit?: number | null;
  monthly_cost_limit?: number | null;
  // Allowed models, null = no restriction
  allowed_models?: string[] | null;
}

/** Create API Key Request */
export interface ApiKeyCreate {
  allowed_models?: string[] | null;
  key_name: string;
  record_details?: boolean;
}

/** Update API Key Request */
export interface ApiKeyUpdate {
  allowed_models?: string[] | null;
  daily_cost_limit?: number | null;
  weekly_cost_limit?: number | null;
  monthly_cost_limit?: number | null;
  key_name?: string;
  is_active?: boolean;
  record_details?: boolean;
  is_mcp_admin?: boolean;
}

/** API Key List Query Params */
export interface ApiKeyListParams {
  is_active?: boolean;
  page?: number;
  page_size?: number;
}