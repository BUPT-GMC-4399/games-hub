-- Standalone native games keep their original primary bundle and API shape.
ALTER TABLE games
    ADD COLUMN windows_bundle_id UUID UNIQUE,
    ADD COLUMN windows_entry_file TEXT,
    ADD COLUMN windows_size_bytes BIGINT,
    ADD CONSTRAINT games_windows_attachment CHECK (
        (windows_bundle_id IS NULL AND windows_entry_file IS NULL AND windows_size_bytes IS NULL)
        OR (windows_bundle_id IS NOT NULL AND bundle_id IS NOT NULL
            AND windows_bundle_id <> bundle_id AND kind IN ('single_html', 'zip_bundle')
            AND windows_entry_file IS NOT NULL AND windows_entry_file ~ '^[0-9a-f]{64}[.]exe$'
            AND windows_size_bytes IS NOT NULL AND windows_size_bytes BETWEEN 1 AND 83886080)
    );
