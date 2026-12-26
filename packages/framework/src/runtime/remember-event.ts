/**
 * Nitro runtime plugin that `pagesPlugin` adds to every app. It runs before
 * the app's middleware and routes, so an action that any of them calls finds
 * the event. See `current-event.ts`.
 */
import { definePlugin } from 'nitro';
import { rememberEvent } from './current-event.js';

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => rememberEvent(event as Parameters<typeof rememberEvent>[0]));
});
