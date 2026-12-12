import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

// Starlight requires the collection; every stored page comes from D1.
export const collections = { docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }) };
