-- An environment holds the apps that run against it (plan 21): its command, port, path and start timeout become its
-- one app, named 'app'. Preview events stored before this carry no app name and are read under the same name.
UPDATE repos
SET profile_json = json_set(profile_json, '$.environments', (
  SELECT json_group_array(json_object(
    'name', json_extract(e.value, '$.name'),
    'apps', json_array(json_object(
      'name', 'app',
      'command', json_extract(e.value, '$.command'),
      'port', json_extract(e.value, '$.port'),
      'path', coalesce(json_extract(e.value, '$.path'), '/'),
      'startTimeoutSeconds', coalesce(json_extract(e.value, '$.startTimeoutSeconds'), 180),
      'changedPaths', json_array()
    ))
  ))
  FROM json_each(profile_json, '$.environments') AS e
))
WHERE json_array_length(profile_json, '$.environments') > 0;
