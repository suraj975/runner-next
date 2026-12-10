-- Each repo's page on its code host, as a runner reported it, for links on the job page (plan 46).
ALTER TABLE runners ADD COLUMN repo_web_json TEXT NOT NULL DEFAULT '{}';
