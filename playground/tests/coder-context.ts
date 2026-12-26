import { H3Event } from 'nitro/h3';
import { coderAccess, issueCoderSession, type CoderIdentity } from '../server/coder-auth.js';

export const testToken = 'coder-test-secret-123456789';
export function authenticatedContext(transport: 'chat' | 'mcp' = 'chat') {
  const event = new H3Event(
    new Request('http://localhost/', {
      headers: { authorization: `Bearer ${process.env.CODER_ACCESS_TOKEN ?? testToken}`, host: 'localhost' },
    }),
  );
  const { sessionId } = issueCoderSession(event);
  if (transport === 'chat') event.context.params = { session: sessionId };
  coderAccess(event);
  return { event, session: { id: transport === 'chat' ? sessionId : 'mcp', seq: 1 } };
}
export function identity(session = 'session', principal = 'alice', transport: 'chat' | 'mcp' = 'chat'): CoderIdentity {
  return { principal, agent: 'coder', session, transport };
}
