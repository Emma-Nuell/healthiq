# 0019. Cohort expression structure

- Status — Accepted for M5
- Date — 2026-12-01
- Approval — Owner approved nested JSON groups and conditions
- Requirements — BE-03, UI-03

A cohort definition stores a JSON expression. A group combines child expressions using `AND` or `OR`. Each child can be a group or a condition, so the dashboard can preserve parentheses and edit a saved definition. A condition identifies the data to evaluate, its comparison, and the comparison value.

A flat list would make single-level rules easy to edit. Nested groups also express rules such as `A AND (B OR C)`, where changing the grouping can change who qualifies.

## First compiler exercise

Start with groups and latest-lab conditions. The compiler takes a validated expression and returns a SQL predicate and an ordered list of bound values. A group compiles its children and joins the resulting predicates inside parentheses. A condition maps a supported comparison to SQL. Test codes, dates, and comparison values use placeholders. Add the other required condition types after this slice works.

```json
{
  "kind": "group",
  "operator": "AND",
  "rules": [
    {
      "kind": "latestLab",
      "testCode": "HBA1C",
      "operator": ">=",
      "value": 8,
      "window": { "start": "2025-01-01", "end": "2025-01-31" }
    },
    {
      "kind": "group",
      "operator": "OR",
      "rules": [
        { "kind": "latestLab", "testCode": "CREAT", "operator": "<", "value": 1.3 },
        { "kind": "latestLab", "testCode": "HGB", "operator": ">=", "value": 10 }
      ]
    }
  ]
}
```

These values are synthetic filter examples. Test that a true inner `OR` group still requires the outer `AND` condition to pass. Check that the order of bound values matches the order of placeholders. [Latest-lab rules](0020-cohort-latest-lab-semantics.md)
