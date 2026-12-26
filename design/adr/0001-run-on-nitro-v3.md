# Run Litro on Nitro v3, and make apps edit their own config

Date: 2026-12-26

Status: Draft

## Context

Litro ran on Nitro v2 (`nitropack`) and h3 v1. Nitro v3 is a new npm package with new import paths, a new event object and a new bundler. Nitro v2 gets no new features. Its install brings a chain of old packages with open security advisories, which users of Litro got too.

An app's `nitro.config.ts` and `server/` files belong to the app. They import Nitro and h3 directly.

## Decision

Litro 0.20 moves to Nitro v3 in one release. It does not support both versions. Apps change their own files with the help of an upgrade guide. The `litro` command stops with a clear message when it finds an app that still uses `nitropack`.

The bundler is Rolldown, the same one that Vite uses.

## Alternatives considered

- **Support v2 and v3 together.** The event object, the streams and the build hooks are different, so most of the runtime would exist twice.
- **Hide the change behind re-exports from Litro.** It would keep old imports alive, but handlers would still behave differently, for example when they return a string. A clear break is easier to understand than a half one.
- **Rewrite the app's files with a command.** Possible later. The edits are few, and the guide lists them.
- **Stay on v2.** The advisories stay, and the later move gets larger.

## Consequences

### Positive

- Very small pages are served faster, pages with much to render are about the same, builds take about a third of the time, and an install has less than half the packages.
- Server Actions work on Cloudflare, because Nitro uses the real `node:crypto` there.
- Pages stream as a web `ReadableStream`, so one page handler serves every runtime.

### Negative

- Every app has to edit its config and its handlers.
- Node 20 and Node 22 before 22.22 are no longer supported.
- The `vercel-edge` target is gone.
- The bundler does not keep the order of imports from different packages, so code that must run first needs its own mechanism.
