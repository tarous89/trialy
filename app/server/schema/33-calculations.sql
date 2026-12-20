-- Strict, deterministic conversions for generated columns and inline expressions.
create or replace function platform.calc_number(v text) returns double precision
language plpgsql immutable strict as $$
begin
 if btrim(v) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$' then return v::double precision; end if;
 return null;
exception when data_exception then return null; end $$;
create or replace function platform.calc_boolean(v text) returns boolean
language sql immutable strict as $$ select case lower(btrim(v)) when 'true' then true when 'false' then false end $$;
create or replace function platform.calc_date(v text) returns date
language plpgsql immutable strict as $$
begin
 if v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return make_date(left(v,4)::int,substr(v,6,2)::int,right(v,2)::int); end if;
 return null;
exception when data_exception then return null; end $$;
create or replace function platform.iso_day(v date) returns text
language sql immutable strict as $$ select to_char(v::timestamp,'YYYY-MM-DD') $$;
create or replace function platform.calc_money(v double precision) returns numeric
language plpgsql immutable strict as $$
begin return v::numeric(20,4); exception when data_exception then return null; end $$;
create or replace function platform.calc_power(v double precision,n double precision) returns double precision
language plpgsql immutable strict as $$
begin return power(v,n); exception when data_exception then return null; end $$;
