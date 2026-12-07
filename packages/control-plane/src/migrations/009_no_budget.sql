-- The budget is gone (plan 16); spent_usd stays as a record of usage.
ALTER TABLE jobs DROP COLUMN budget_usd;
