/**
 * Nitro runtime plugin that `pagesPlugin` adds to a build that runs as its own
 * server process.
 *
 * When the program that started the server is gone, stdout and stderr are
 * closed pipes, and a write to one fails. With no `error` listener on the
 * stream that failure is an `uncaughtException`. Nitro logs it with
 * `console.error`, which fails in the same way, and the server loops at 100%
 * CPU. A stop signal is enough to start it, because the server prints a
 * message when it stops, so only SIGKILL ended the process.
 *
 * A log line that nobody can read is not an error of the server.
 */
import { definePlugin } from 'nitro';

export default definePlugin(() => {
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
});
