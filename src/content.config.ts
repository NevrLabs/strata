import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { defineCollection } from 'astro:content';

// Starlight requires the collection; Strata serves every page from D1, so it stays empty.
export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
};
