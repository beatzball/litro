/**
 * adapter/fast/ssr-init.ts — FAST SSR initialization (server-only)
 *
 * This module MUST be imported before any FAST Element component code is
 * evaluated on the server. It:
 *   1. Installs the DOM shim (provides globalThis.document, HTMLElement, etc.)
 *   2. Calls fastSSR() which patches FAST Element's internals to use
 *      SSR-compatible rendering (SSRElementController, SSR template compiler)
 *   3. Makes the renderer print bound values as text (ssr-escape.ts)
 *
 * The templateRenderer is stored as a module-level singleton so the adapter's
 * renderPage() can access it without re-initializing.
 *
 * Import order matters:
 *   DOM shim → fastSSR() → component imports → render
 *   If components are defined before fastSSR(), their templates use the
 *   browser compiler which accesses DOM APIs that don't exist in Node.
 */

import '@microsoft/fast-ssr/install-dom-shim.js';
import fastSSR from '@microsoft/fast-ssr';
import { skipDefinitionSubscriptions } from './ssr-subscriptions.js';
import * as fastElement from '@microsoft/fast-element';
import { escapeBoundValues } from './ssr-escape.js';

const ssrResult = fastSSR({ renderMode: 'async' });
skipDefinitionSubscriptions();
escapeBoundValues(ssrResult.templateRenderer, fastElement);

export const templateRenderer: ReturnType<typeof fastSSR>['templateRenderer'] = ssrResult.templateRenderer;
