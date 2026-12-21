-- What a runner last said of its desktop app (board 42): {"open":bool,"atSignIn":bool|null}, or null when it has none.
ALTER TABLE runners ADD COLUMN desktop_json TEXT;
