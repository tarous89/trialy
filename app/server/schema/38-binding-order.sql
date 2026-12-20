-- Preserve the order in which the manifest links its tables and fields.
-- An update can move a tuple, and a different index can change scan order.
-- Old bindings have no saved order. Capture their current order once.
alter table platform.app_bindings
  add column if not exists binding_order bigint generated always as identity;
alter table platform.app_binding_columns
  add column if not exists field_order bigint generated always as identity;
