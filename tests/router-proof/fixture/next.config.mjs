import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** @type {import('next').NextConfig} */
export default {
  // the page imports the storefront's own emailed-token module from apps/web
  turbopack: { root },
  agentRules: false,
  experimental: { agentUpgrade: false },
};
