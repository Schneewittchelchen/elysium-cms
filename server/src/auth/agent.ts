import { randomToken } from '../lib/crypto';
import type { AuthContext } from './session';

/**
 * Aufrufe eines Agenten (MCP) laufen intern über dieselben Routen wie die Oberfläche – so gelten dieselben Prüfungen,
 * ohne dass es sie ein zweites Mal gibt. Wer der Aufrufer ist, steht für die Dauer des Aufrufs hier; der Schlüssel dazu
 * ist zufällig, gilt genau einmal und verlässt den Prozess nie.
 */
export const AGENT_CALL_HEADER = 'x-elysium-agent-call';
const calls = new Map<string, AuthContext>();

export function beginAgentCall(auth: AuthContext): string {
  const key = randomToken(32);
  calls.set(key, auth);
  return key;
}
export function endAgentCall(key: string) {
  calls.delete(key);
}
export function agentCall(key: unknown): AuthContext | null {
  return typeof key === 'string' ? (calls.get(key) ?? null) : null;
}
