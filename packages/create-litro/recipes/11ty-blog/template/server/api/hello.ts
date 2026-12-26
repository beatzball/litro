import { defineEventHandler } from 'nitro/h3';

export default defineEventHandler(() => ({
  message: 'Hello from {{projectName}}!',
  timestamp: new Date().toISOString(),
}));
