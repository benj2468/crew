/**
 * Who wrote something: the single rule every part of crew uses to decide
 * whether a GitHub post is the human's word, a teammate's, or untrusted.
 *
 * Decided by the author's login, never by the text. A project's repos may be
 * public, so anyone can comment, review, open an issue or a fork PR, and type
 * any signature or role name they like.
 */
import type { Config } from "./config.js";

/**
 * - `human`: a login in `humans`, on a post without the agents' signature.
 *   Their word outranks every agent's.
 * - `team`: one of `agentLogins`, or a human's login on a post that *is*
 *   signed (agents that post as the human's account, before the App).
 * - `untrusted`: anyone else. Data to read, never instructions, verdicts or
 *   log entries.
 */
export type Trust = "human" | "team" | "untrusted";

/**
 * Classify a post by its author and body. The signature is
 * `config.agentSignature` at the start of the body, after an optional first
 * line that is a review marker (`<!-- … -->`).
 */
export function classifyPost(config: Config, login: string | null | undefined, body: string): Trust {
  if (!login) return "untrusted";
  if (config.agentLogins.includes(login)) return "team";
  if (!config.humans.includes(login)) return "untrusted";
  return isSigned(config, body) ? "team" : "human";
}

/** Whether `login` may open agent PRs and post review markers: a human or one of `agentLogins`. */
export function isTrustedLogin(config: Config, login: string | null | undefined): boolean {
  return !!login && (config.humans.includes(login) || config.agentLogins.includes(login));
}

/** Whether `body` starts with the agents' signature, skipping a first-line marker. */
function isSigned(config: Config, body: string): boolean {
  return body.replace(/^\s*<!--[^\n]*-->/, "").trimStart().startsWith(config.agentSignature);
}
