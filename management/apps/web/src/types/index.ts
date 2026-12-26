export interface ColumnOption<T = any> {
  type?: 'selection' | 'expand' | 'index' | 'globalIndex'; prop?: string; label?: string;
  useSlot?: boolean; useHeaderSlot?: boolean; slotName?: string; headerSlotName?: string;
  formatter?: (row: T) => any; [key: string]: any;
}
export interface User { id: number; username: string; display_name: string; is_super_admin: boolean; session_id: string; permissions: string[] }
export interface Settings { site_name: string; admin_title: string; logo_data: string }
export interface Menu { id: number; parent_id: number | null; title: string; kind: 'directory' | 'page'; path: string; component: string; icon: string; permission_code: string | null; sort_order: number; enabled: boolean; children?: Menu[] }
export interface Admin { id: number; username: string; display_name: string; enabled: boolean; is_super_admin: boolean; role_ids: number[]; roles: string[]; created_at: string; updated_at: string }
export interface Role { id: number; name: string; description: string; enabled: boolean; permission_codes: string[]; member_count: number; created_at: string }
export interface Permission { code: string; name: string; module: string; description: string; enabled: boolean; built_in: boolean }
export interface OperationLog { id: number; username: string; action: string; target: string; method: string; path: string; status_code: number; ip: string; request_id: string; duration_ms: number; created_at: string }
export interface LoginLog { id: number; username: string; success: boolean; reason: string; ip: string; user_agent: string; created_at: string }
export interface Session { id: string; user_id: number; username: string; display_name: string; ip: string; user_agent: string; created_at: string; last_seen_at: string; expires_at: string; is_current: boolean }
export interface ListResult<T> { items: T[]; total: number; page: number; pageSize: number }
