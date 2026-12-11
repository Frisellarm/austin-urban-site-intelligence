{#
  Route models to exact BigQuery datasets in prod (`staging`, `marts`),
  while isolating all dev runs inside the developer's sandbox dataset (`dev_sandbox` or custom `DBT_DATASET`).
#}
{% macro generate_schema_name(custom_schema_name, node) -%}
    {%- if target.name == 'prod' and custom_schema_name is not none -%}
        {{ custom_schema_name | trim }}
    {%- else -%}
        {{ target.schema | trim }}
    {%- endif -%}
{%- endmacro %}
