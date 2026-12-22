-- Native builds use a content-addressed entry and never enter the web player.
ALTER TABLE games DROP CONSTRAINT games_kind_check,
    ADD CONSTRAINT games_kind_check CHECK (kind IN ('single_html', 'zip_bundle', 'windows_exe'));
ALTER TABLE game_bundle_versions DROP CONSTRAINT game_bundle_versions_kind_check,
    ADD CONSTRAINT game_bundle_versions_kind_check CHECK (kind IN ('single_html', 'zip_bundle', 'windows_exe'));
