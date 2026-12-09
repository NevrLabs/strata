-- N4: the editor's `order` field is stored on the revision, like `description`,
-- and copied to `pages."order"` when that revision is published. NULL means
-- "keep the page's current order" (every revision written before this one).
ALTER TABLE revisions ADD COLUMN "order" INTEGER;
