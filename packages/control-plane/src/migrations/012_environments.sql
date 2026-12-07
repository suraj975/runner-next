-- A repo's one preview becomes its first environment (plan 18); the profile schema no longer has `preview`.
UPDATE repos
SET profile_json = json_set(
  json_remove(profile_json, '$.preview'),
  '$.environments', json_array(json_object(
    'name', 'Default',
    'command', json_extract(profile_json, '$.preview.command'),
    'port', json_extract(profile_json, '$.preview.port'),
    'path', coalesce(json_extract(profile_json, '$.preview.path'), '/'),
    'startTimeoutSeconds', coalesce(json_extract(profile_json, '$.preview.startTimeoutSeconds'), 180)
  )),
  '$.defaultEnvironment', 'Default'
)
WHERE json_extract(profile_json, '$.preview') IS NOT NULL;
