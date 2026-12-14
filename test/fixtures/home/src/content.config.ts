import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

// Starlight requires the collection; the fixture stores no page in it.
export const collections = { docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }) };
