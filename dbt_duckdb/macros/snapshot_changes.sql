{#
  Reusable version-over-version change audit macro for any dbt snapshot table (DuckDB SQL).
  - snapshot_relation: ref('snap_...')
  - unique_key:        primary key tracked by the snapshot
  - tracked_cols:      list of columns to expose side-by-side as prev_<col> / new_<col>
  - context_cols:      optional extra columns to carry through (e.g., zip_code)
  - changes_only:      when true, filters to post-baseline updates (version_number > 1)
#}
{% macro snapshot_changes(snapshot_relation, unique_key, tracked_cols, context_cols=[], changes_only=false) %}
WITH versioned AS (
    SELECT
        {{ unique_key }},
        {% for col in context_cols -%}
        {{ col }},
        {% endfor -%}
        {% for col in tracked_cols -%}
        {{ col }},
        LAG({{ col }}) OVER (
            PARTITION BY {{ unique_key }}
            ORDER BY dbt_valid_from
        ) AS prev_{{ col }},
        {% endfor -%}
        ROW_NUMBER() OVER (
            PARTITION BY {{ unique_key }}
            ORDER BY dbt_valid_from
        ) AS version_number,
        dbt_valid_from AS valid_from,
        dbt_valid_to AS valid_to,
        (dbt_valid_to IS NULL) AS is_current
    FROM {{ snapshot_relation }}
)
SELECT
    {{ unique_key }},
    version_number,
    CASE
        WHEN version_number = 1 THEN 'INITIAL_LOAD'
        ELSE 'UPDATED'
    END AS change_type,
    valid_from AS changed_at,
    valid_to,
    is_current,
    {% for col in context_cols -%}
    {{ col }},
    {% endfor -%}
    CASE
        WHEN version_number = 1 THEN ''
        ELSE CONCAT_WS(
            ', ',
            {% for col in tracked_cols -%}
            CASE
                WHEN prev_{{ col }} IS DISTINCT FROM {{ col }} THEN '{{ col }}'
            END{% if not loop.last %},{% endif %}
            {% endfor %}
        )
    END AS changed_fields,
    CASE
        WHEN version_number = 1 THEN 'Initial snapshot baseline'
        ELSE CONCAT_WS(
            ' | ',
            {% for col in tracked_cols -%}
            CASE
                WHEN prev_{{ col }} IS DISTINCT FROM {{ col }} THEN CONCAT(
                    '{{ col }}: ',
                    COALESCE(CAST(prev_{{ col }} AS VARCHAR), 'NULL'),
                    ' -> ',
                    COALESCE(CAST({{ col }} AS VARCHAR), 'NULL')
                )
            END{% if not loop.last %},{% endif %}
            {% endfor %}
        )
    END AS change_summary,
    {% for col in tracked_cols -%}
    prev_{{ col }},
    {{ col }} AS new_{{ col }}{% if not loop.last %},{% endif %}
    {% endfor %}
FROM versioned
{% if changes_only -%}
WHERE version_number > 1
{% endif -%}
{% endmacro %}
