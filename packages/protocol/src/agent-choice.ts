import {z} from 'zod';

/** A reference to a trusted, already installed local ACP profile. Only the
 * server has launch data. Never treat an arbitrary manifest as a registration. */
export const localAgentId=z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).refine(s=>!['local-acp','local-acp-handoff','default'].includes(s));
export const localAgentLabel=z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,47}$/u).refine(s=>s.trim()===s);
export const agentChoice=z.strictObject({id:localAgentId,revision:z.string().regex(/^[a-f0-9]{64}$/)});
export type AgentChoice=z.infer<typeof agentChoice>;
