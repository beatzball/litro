import { createError, defineEventHandler, getRequestHeader, getRequestURL, setResponseHeader } from 'nitro/h3';
import { AgentError } from '@beatzball/litro-agent';
import { issueCoderSession } from '../../coder-auth.js';

export default defineEventHandler((event) => {
  try {
    const origin = getRequestHeader(event, 'origin');
    if (getRequestHeader(event, 'x-litro-agent') !== '1' ||
        getRequestHeader(event, 'sec-fetch-site') === 'cross-site' ||
        (origin && origin !== getRequestURL(event, { xForwardedProto: true }).origin)) {
      throw new AgentError('Sign in from the coder page on this server.', { status: 403 });
    }
    setResponseHeader(event, 'cache-control', 'no-store');
    return issueCoderSession(event);
  } catch (error) {
    // Nitro answers 500 for any error that h3 did not make.
    if (error instanceof AgentError) throw createError({ status: error.status, message: error.message });
    throw error;
  }
});
