CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    device TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS images_category_created ON images (category, created_at DESC);
CREATE INDEX IF NOT EXISTS images_device_category ON images (device, category);

CREATE TABLE IF NOT EXISTS votes (
    device TEXT NOT NULL,
    image_id TEXT NOT NULL,
    category TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (device, image_id)
);
CREATE INDEX IF NOT EXISTS votes_image ON votes (image_id);
CREATE INDEX IF NOT EXISTS votes_device_category ON votes (device, category);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
